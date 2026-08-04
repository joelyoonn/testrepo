import type { App, TFile } from "obsidian";
import { Notice } from "obsidian";
import { ApiError, classifyNote, isRetryable } from "./claude";
import type { CataloguerData, Classification, ProcessedRecord } from "./types";
import { normaliseTerm, recordUse, releaseUses } from "./vocabulary";

export interface TagResult {
	file: TFile;
	status: "tagged" | "skipped" | "failed";
	genre?: string;
	tags?: string[];
	reason?: string;
}

export interface RunSummary {
	tagged: number;
	skipped: number;
	failed: number;
	failures: { path: string; reason: string }[];
	cancelled: boolean;
}

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

/**
 * Owns everything that happens to a note: deciding whether it is in scope,
 * calling Claude, and writing the result back into frontmatter.
 */
export class Cataloguer {
	private cancelled = false;
	private running = false;

	constructor(
		private readonly app: App,
		private readonly data: CataloguerData,
		private readonly persist: () => Promise<void>,
	) {}

	get isRunning(): boolean {
		return this.running;
	}

	cancel(): void {
		if (this.running) this.cancelled = true;
	}

	/** Files the user's include/exclude settings say we may touch. */
	filesInScope(): TFile[] {
		return this.app.vault.getMarkdownFiles().filter((file) => this.inScope(file));
	}

	inScope(file: TFile): boolean {
		const { includeFolders, excludeFolders } = this.data.settings;
		const path = file.path;
		const under = (folder: string) => path === folder || path.startsWith(`${folder}/`);

		if (excludeFolders.some(under)) return false;
		if (includeFolders.length > 0 && !includeFolders.some(under)) return false;
		return true;
	}

	/**
	 * True when the note already carries a genre and tags and its body has not
	 * changed since we last catalogued it.
	 */
	async isUpToDate(file: TFile): Promise<boolean> {
		const record = this.data.processed[file.path];
		if (!record) return false;

		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		if (!frontmatter?.[this.data.settings.genreProperty]) return false;

		const body = stripFrontmatter(await this.app.vault.cachedRead(file));
		return hashString(body) === record.hash;
	}

	/** Classify one note and write the result into its frontmatter. */
	async tagFile(file: TFile, options: { force?: boolean } = {}): Promise<TagResult> {
		const settings = this.data.settings;

		if (!options.force && settings.skipUnchanged && (await this.isUpToDate(file))) {
			return { file, status: "skipped", reason: "unchanged since last run" };
		}

		const body = stripFrontmatter(await this.app.vault.cachedRead(file)).trim();
		if (body.length === 0) {
			return { file, status: "skipped", reason: "note is empty" };
		}

		const truncated =
			body.length > settings.maxChars
				? `${body.slice(0, settings.maxChars)}\n\n[note truncated for classification]`
				: body;

		const classification = await this.classifyWithRetry(file, truncated);
		const { genre, tags } = this.applyVocabulary(file, classification);

		await this.writeFrontmatter(file, genre, tags, classification.summary);

		this.data.processed[file.path] = {
			hash: hashString(body),
			taggedAt: Date.now(),
			genre,
			tags,
		} satisfies ProcessedRecord;

		await this.persist();
		return { file, status: "tagged", genre, tags };
	}

	/** Catalogue many notes, a few at a time, with a live progress notice. */
	async tagFiles(files: TFile[], options: { force?: boolean } = {}): Promise<RunSummary> {
		const summary: RunSummary = {
			tagged: 0,
			skipped: 0,
			failed: 0,
			failures: [],
			cancelled: false,
		};

		if (files.length === 0) return summary;

		this.running = true;
		this.cancelled = false;

		const notice = new Notice(`Cataloguing 0/${files.length}…`, 0);
		let done = 0;
		let cursor = 0;

		const worker = async (): Promise<void> => {
			while (!this.cancelled) {
				const index = cursor++;
				if (index >= files.length) return;
				const file = files[index];

				try {
					const result = await this.tagFile(file, options);
					if (result.status === "tagged") summary.tagged += 1;
					else summary.skipped += 1;
				} catch (error) {
					summary.failed += 1;
					summary.failures.push({ path: file.path, reason: describeError(error) });
					// An auth failure will fail identically for every remaining
					// note, so stop rather than burning through the whole vault.
					if (error instanceof ApiError && error.status === 401) this.cancelled = true;
				}

				done += 1;
				notice.setMessage(`Cataloguing ${done}/${files.length}…`);
			}
		};

		const lanes = Math.max(1, Math.min(this.data.settings.concurrency, 8));
		try {
			await Promise.all(Array.from({ length: lanes }, worker));
		} finally {
			notice.hide();
			summary.cancelled = this.cancelled;
			this.running = false;
			this.cancelled = false;
			await this.persist();
		}

		return summary;
	}

	/**
	 * Rebuild the vocabulary from what is already in the vault's frontmatter.
	 * Descriptions the model wrote are preserved where the term survives.
	 */
	async rebuildVocabulary(): Promise<{ genres: number; tags: number }> {
		const settings = this.data.settings;
		const previousGenres = new Map(this.data.genres.map((e) => [e.term, e.description]));
		const previousTags = new Map(this.data.tags.map((e) => [e.term, e.description]));

		this.data.genres = [];
		this.data.tags = [];

		for (const file of this.filesInScope()) {
			const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!frontmatter) continue;

			for (const term of toTermList(frontmatter[settings.genreProperty])) {
				recordUse(this.data.genres, term, previousGenres.get(normaliseTerm(term)) ?? "");
			}
			for (const term of toTermList(frontmatter[settings.tagsProperty])) {
				recordUse(this.data.tags, term, previousTags.get(normaliseTerm(term)) ?? "");
			}
		}

		await this.persist();
		return { genres: this.data.genres.length, tags: this.data.tags.length };
	}

	private async classifyWithRetry(file: TFile, body: string): Promise<Classification> {
		const maxAttempts = 3;
		let lastError: unknown;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return await classifyNote(this.data.settings, {
					title: file.basename,
					body,
					genres: this.data.genres,
					tags: this.data.tags,
				});
			} catch (error) {
				lastError = error;
				if (!isRetryable(error) || attempt === maxAttempts || this.cancelled) break;
				const backoff = error.retryAfterMs ?? 2000 * 2 ** (attempt - 1);
				await sleep(backoff);
			}
		}

		throw lastError;
	}

	/**
	 * Fold the model's answer back into the vocabulary: adopt genuinely new
	 * terms, bump counts on reused ones, and release the terms the note used to
	 * carry so counts track reality rather than only ever growing.
	 */
	private applyVocabulary(
		file: TFile,
		classification: Classification,
	): { genre: string; tags: string[] } {
		const settings = this.data.settings;
		const previous = this.data.processed[file.path];
		if (previous) {
			releaseUses(this.data.genres, [previous.genre]);
			releaseUses(this.data.tags, previous.tags);
		}

		const descriptions = new Map(
			(classification.new_terms ?? []).map((t) => [normaliseTerm(t.term), t] as const),
		);

		const genre = normaliseTerm(classification.genre) || "unsorted";
		recordUse(this.data.genres, genre, descriptions.get(genre)?.description ?? "");

		const tags: string[] = [];
		for (const raw of classification.tags ?? []) {
			const term = normaliseTerm(raw);
			if (!term || tags.includes(term)) continue;
			if (tags.length >= settings.maxTags) break;
			recordUse(this.data.tags, term, descriptions.get(term)?.description ?? "");
			tags.push(term);
		}

		return { genre, tags };
	}

	private async writeFrontmatter(
		file: TFile,
		genre: string,
		tags: string[],
		summary: string,
	): Promise<void> {
		const settings = this.data.settings;
		await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
			frontmatter[settings.genreProperty] = genre;

			// Merge rather than overwrite: tags the user added by hand, or that
			// another plugin manages, are not ours to delete.
			const existing = toTermList(frontmatter[settings.tagsProperty]);
			const previous = this.data.processed[file.path]?.tags ?? [];
			const keep = existing.filter((term) => !previous.includes(normaliseTerm(term)));
			const merged = new Set([...keep.map(normaliseTerm).filter(Boolean), ...tags]);
			frontmatter[settings.tagsProperty] = [...merged];

			if (settings.writeSummary && summary) {
				frontmatter[settings.summaryProperty] = summary;
			}
		});
	}
}

export function stripFrontmatter(content: string): string {
	return content.replace(FRONTMATTER_RE, "");
}

/** Frontmatter values arrive as a string, a list, or nothing at all. */
export function toTermList(value: unknown): string[] {
	if (typeof value === "string") {
		return value
			.split(/[,\n]/)
			.map((part) => part.trim().replace(/^#/, ""))
			.filter(Boolean);
	}
	if (Array.isArray(value)) {
		return value
			.filter((item): item is string => typeof item === "string")
			.map((item) => item.trim().replace(/^#/, ""))
			.filter(Boolean);
	}
	return [];
}

/** djb2 — we only need change detection, not cryptographic strength. */
export function hashString(input: string): string {
	let hash = 5381;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
	}
	return (hash >>> 0).toString(36);
}

export function describeError(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
