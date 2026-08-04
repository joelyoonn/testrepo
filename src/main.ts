import { Notice, Plugin, TFile, TFolder } from "obsidian";
import { Cataloguer, describeError, type RunSummary } from "./cataloguer";
import { CataloguerSettingTab } from "./settings-tab";
import { DEFAULT_DATA, DEFAULT_SETTINGS, type CataloguerData } from "./types";
import { VocabularyModal } from "./vocab-modal";

export default class IdeaCataloguerPlugin extends Plugin {
	data: CataloguerData = structuredClone(DEFAULT_DATA);
	cataloguer!: Cataloguer;

	private autoTagTimers = new Map<string, number>();

	async onload(): Promise<void> {
		await this.loadPluginData();

		this.cataloguer = new Cataloguer(this.app, this.data, () => this.savePluginData());

		this.addRibbonIcon("tags", "Catalogue this note", () => {
			void this.catalogueActiveNote();
		});

		this.addCommand({
			id: "catalogue-current-note",
			name: "Catalogue current note",
			callback: () => void this.catalogueActiveNote(),
		});

		this.addCommand({
			id: "recatalogue-current-note",
			name: "Re-catalogue current note (ignore cache)",
			callback: () => void this.catalogueActiveNote({ force: true }),
		});

		this.addCommand({
			id: "catalogue-vault",
			name: "Catalogue all notes in scope",
			callback: () => void this.catalogueAll(),
		});

		this.addCommand({
			id: "catalogue-folder",
			name: "Catalogue notes in the current note's folder",
			callback: () => void this.catalogueCurrentFolder(),
		});

		this.addCommand({
			id: "rebuild-vocabulary",
			name: "Rebuild vocabulary from existing frontmatter",
			callback: () => void this.rebuildVocabulary(),
		});

		this.addCommand({
			id: "manage-vocabulary",
			name: "Browse vocabulary",
			callback: () => new VocabularyModal(this.app, this).open(),
		});

		this.addCommand({
			id: "cancel-run",
			name: "Stop the running catalogue job",
			checkCallback: (checking) => {
				if (!this.cataloguer.isRunning) return false;
				if (!checking) this.cataloguer.cancel();
				return true;
			},
		});

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (file instanceof TFolder) {
					menu.addItem((item) =>
						item
							.setTitle("Catalogue notes in this folder")
							.setIcon("tags")
							.onClick(() => void this.catalogueFolder(file)),
					);
				} else if (file instanceof TFile && file.extension === "md") {
					menu.addItem((item) =>
						item
							.setTitle("Catalogue this note")
							.setIcon("tags")
							.onClick(() => void this.catalogueFile(file, { force: true })),
					);
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && file.extension === "md") this.scheduleAutoTag(file);
			}),
		);

		this.addSettingTab(new CataloguerSettingTab(this.app, this));
	}

	onunload(): void {
		for (const timer of this.autoTagTimers.values()) window.clearTimeout(timer);
		this.autoTagTimers.clear();
		this.cataloguer?.cancel();
	}

	async loadPluginData(): Promise<void> {
		const stored = (await this.loadData()) as Partial<CataloguerData> | null;
		this.data = {
			settings: { ...DEFAULT_SETTINGS, ...(stored?.settings ?? {}) },
			genres: stored?.genres ?? [],
			tags: stored?.tags ?? [],
			processed: stored?.processed ?? {},
		};
	}

	async savePluginData(): Promise<void> {
		await this.saveData(this.data);
	}

	private async catalogueActiveNote(options: { force?: boolean } = {}): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") {
			new Notice("Open a markdown note first.");
			return;
		}
		await this.catalogueFile(file, options);
	}

	private async catalogueFile(file: TFile, options: { force?: boolean } = {}): Promise<void> {
		if (!this.cataloguer.inScope(file)) {
			new Notice(`${file.basename} is outside the folders configured for cataloguing.`);
			return;
		}

		const notice = new Notice(`Cataloguing ${file.basename}…`, 0);
		try {
			const result = await this.cataloguer.tagFile(file, options);
			notice.hide();
			if (result.status === "tagged") {
				const tags = result.tags?.length ? ` · ${result.tags.join(", ")}` : "";
				new Notice(`${file.basename} → ${result.genre}${tags}`);
			} else {
				new Notice(`Skipped ${file.basename}: ${result.reason}`);
			}
		} catch (error) {
			notice.hide();
			new Notice(`Could not catalogue ${file.basename}: ${describeError(error)}`, 8000);
		}
	}

	private async catalogueAll(): Promise<void> {
		if (this.cataloguer.isRunning) {
			new Notice("A catalogue job is already running.");
			return;
		}
		const files = this.cataloguer.filesInScope();
		if (files.length === 0) {
			new Notice("No notes in scope. Check the folder settings.");
			return;
		}
		this.reportRun(await this.cataloguer.tagFiles(files));
	}

	private async catalogueCurrentFolder(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		const folder = file?.parent;
		if (!folder) {
			new Notice("Open a note inside a folder first.");
			return;
		}
		await this.catalogueFolder(folder);
	}

	private async catalogueFolder(folder: TFolder): Promise<void> {
		if (this.cataloguer.isRunning) {
			new Notice("A catalogue job is already running.");
			return;
		}
		const prefix = folder.isRoot() ? "" : `${folder.path}/`;
		const files = this.cataloguer
			.filesInScope()
			.filter((file) => file.path.startsWith(prefix));

		if (files.length === 0) {
			new Notice(`No notes in scope under ${folder.path || "the vault root"}.`);
			return;
		}
		this.reportRun(await this.cataloguer.tagFiles(files));
	}

	private async rebuildVocabulary(): Promise<void> {
		const { genres, tags } = await this.cataloguer.rebuildVocabulary();
		new Notice(`Vocabulary rebuilt: ${genres} genres, ${tags} tags.`);
	}

	private reportRun(summary: RunSummary): void {
		const parts = [`${summary.tagged} catalogued`];
		if (summary.skipped) parts.push(`${summary.skipped} skipped`);
		if (summary.failed) parts.push(`${summary.failed} failed`);
		if (summary.cancelled) parts.push("stopped early");
		new Notice(parts.join(" · "), 8000);

		if (summary.failures.length > 0) {
			console.error("[Idea Cataloguer] failures:", summary.failures);
		}
	}

	/**
	 * Debounced auto-tagging. Deliberately quiet: it does nothing while a batch
	 * job is running, and never re-tags a note whose body hasn't changed.
	 */
	private scheduleAutoTag(file: TFile): void {
		if (!this.data.settings.autoTagOnSave) return;
		if (!this.cataloguer.inScope(file)) return;

		const existing = this.autoTagTimers.get(file.path);
		if (existing) window.clearTimeout(existing);

		const delay = Math.max(5, this.data.settings.autoTagDelaySeconds) * 1000;
		const timer = window.setTimeout(() => {
			this.autoTagTimers.delete(file.path);
			if (this.cataloguer.isRunning) return;
			void this.cataloguer.tagFile(file).catch((error: unknown) => {
				console.error(`[Idea Cataloguer] auto-tag failed for ${file.path}`, error);
			});
		}, delay);

		this.autoTagTimers.set(file.path, timer);
	}
}
