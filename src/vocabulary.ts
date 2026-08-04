import type { VocabEntry } from "./types";

/**
 * Obsidian tags cannot contain spaces and are matched case-insensitively, so
 * every term is squashed to kebab-case before it is stored or written out.
 * Terms that normalise to nothing (punctuation only) are dropped by the caller.
 */
export function normaliseTerm(raw: string): string {
	return raw
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9/]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60);
}

export function findEntry(vocab: VocabEntry[], term: string): VocabEntry | undefined {
	const normalised = normaliseTerm(term);
	return vocab.find((entry) => entry.term === normalised);
}

/**
 * Record a use of `term`. Adds it to the vocabulary if it is new, otherwise
 * bumps its count and fills in a description if we didn't have one.
 */
export function recordUse(vocab: VocabEntry[], term: string, description = ""): VocabEntry | null {
	const normalised = normaliseTerm(term);
	if (!normalised) return null;

	const existing = findEntry(vocab, normalised);
	if (existing) {
		existing.count += 1;
		if (!existing.description && description) existing.description = description;
		return existing;
	}

	const entry: VocabEntry = { term: normalised, description, count: 1 };
	vocab.push(entry);
	return entry;
}

/** Decrement counts for terms a note used to carry but no longer does. */
export function releaseUses(vocab: VocabEntry[], terms: string[]): void {
	for (const term of terms) {
		const entry = findEntry(vocab, term);
		if (entry) entry.count = Math.max(0, entry.count - 1);
	}
}

export function sortVocab(vocab: VocabEntry[]): VocabEntry[] {
	return [...vocab].sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
}

/**
 * Render the vocabulary for the prompt. Sorted by count so the model sees the
 * vault's established terms first; that plus an explicit "prefer these"
 * instruction is what keeps `ai-tools` from spawning `ai-tooling` next week.
 */
export function renderVocab(vocab: VocabEntry[], label: string): string {
	if (vocab.length === 0) {
		return `Existing ${label}: (none yet — this is a fresh vault)`;
	}
	const lines = sortVocab(vocab).map((entry) => {
		const gloss = entry.description ? ` — ${entry.description}` : "";
		return `- ${entry.term} (${entry.count} note${entry.count === 1 ? "" : "s"})${gloss}`;
	});
	return `Existing ${label}:\n${lines.join("\n")}`;
}
