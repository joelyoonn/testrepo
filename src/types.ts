/** A term in the controlled vocabulary — either a genre or a tag. */
export interface VocabEntry {
	/** Kebab-case term as it is written into frontmatter. */
	term: string;
	/** Short gloss shown to the model so it can reuse the term consistently. */
	description: string;
	/** How many notes currently carry this term, as far as we know. */
	count: number;
}

/** What the model returned for one note. */
export interface Classification {
	genre: string;
	tags: string[];
	new_terms: NewTerm[];
	summary: string;
}

export interface NewTerm {
	term: string;
	kind: "genre" | "tag";
	description: string;
}

/** Per-note bookkeeping so unchanged notes can be skipped on later runs. */
export interface ProcessedRecord {
	hash: string;
	taggedAt: number;
	genre: string;
	tags: string[];
}

export interface CataloguerSettings {
	apiKey: string;
	model: string;
	effort: "low" | "medium" | "high";
	/** Folders to catalogue. Empty means the whole vault. */
	includeFolders: string[];
	excludeFolders: string[];
	genreProperty: string;
	tagsProperty: string;
	summaryProperty: string;
	writeSummary: boolean;
	maxTags: number;
	allowNewTerms: boolean;
	maxChars: number;
	concurrency: number;
	skipUnchanged: boolean;
	autoTagOnSave: boolean;
	autoTagDelaySeconds: number;
}

export interface CataloguerData {
	settings: CataloguerSettings;
	genres: VocabEntry[];
	tags: VocabEntry[];
	processed: Record<string, ProcessedRecord>;
}

export const DEFAULT_SETTINGS: CataloguerSettings = {
	apiKey: "",
	model: "claude-opus-5",
	effort: "low",
	includeFolders: [],
	excludeFolders: [],
	genreProperty: "genre",
	tagsProperty: "tags",
	summaryProperty: "idea-summary",
	writeSummary: false,
	maxTags: 4,
	allowNewTerms: true,
	maxChars: 6000,
	concurrency: 3,
	skipUnchanged: true,
	autoTagOnSave: false,
	autoTagDelaySeconds: 60,
};

export const DEFAULT_DATA: CataloguerData = {
	settings: DEFAULT_SETTINGS,
	genres: [],
	tags: [],
	processed: {},
};
