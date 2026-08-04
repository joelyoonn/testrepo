import { requestUrl } from "obsidian";
import type { Classification, CataloguerSettings, VocabEntry } from "./types";
import { renderVocab } from "./vocabulary";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

/**
 * Instructions that don't change between notes. Kept in its own system block so
 * it sits at the front of the cacheable prefix — see the cache_control below.
 */
const SYSTEM_INSTRUCTIONS = `You are cataloguing a personal idea vault: short notes where someone has written down an idea, an observation, a plan, or a half-formed thought.

For each note you receive, assign:
- exactly one genre — the broad kind of thing this note is, at the level you would use to shelve it
- up to {{MAX_TAGS}} tags — the specific subject matter, domains, and themes it touches

Rules for choosing terms:
- Prefer a term from the existing vocabulary whenever one fits the note reasonably well. Reusing an established term is almost always better than coining a near-duplicate.
- Only introduce a new term when nothing in the vocabulary covers the note. A new term must be reusable across future notes, not a restatement of this one note's title.
- Terms are lowercase kebab-case, one to three words: "product-ideas", "urban-planning", "reading-notes". No spaces, no "#", no camelCase.
- Tag what the note is *about*, not incidental mentions. A note about a startup idea that mentions coffee in passing is not tagged "coffee".
- Genres describe form and intent ("essay-seed", "product-idea", "question", "reading-note"); tags describe subject.
- Write the summary as one plain sentence, under 20 words, saying what the idea is. No preamble.

Report every term you chose that is not already in the vocabulary under new_terms, with a one-line description written for whoever maintains this vocabulary next.`;

interface AnthropicContentBlock {
	type: string;
	text?: string;
}

interface AnthropicResponse {
	content?: AnthropicContentBlock[];
	stop_reason?: string;
	stop_details?: { category?: string | null; explanation?: string | null } | null;
	usage?: Record<string, unknown>;
}

const RESPONSE_SCHEMA = {
	type: "object",
	properties: {
		genre: {
			type: "string",
			description: "One kebab-case genre for this note.",
		},
		tags: {
			type: "array",
			items: { type: "string" },
			description: "Kebab-case subject tags, most relevant first.",
		},
		new_terms: {
			type: "array",
			description: "Terms used above that are not already in the supplied vocabulary.",
			items: {
				type: "object",
				properties: {
					term: { type: "string" },
					kind: { type: "string", enum: ["genre", "tag"] },
					description: {
						type: "string",
						description: "One line on when this term should be used again.",
					},
				},
				required: ["term", "kind", "description"],
				additionalProperties: false,
			},
		},
		summary: {
			type: "string",
			description: "One sentence, under 20 words, saying what the idea is.",
		},
	},
	required: ["genre", "tags", "new_terms", "summary"],
	additionalProperties: false,
} as const;

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly retryAfterMs: number | null = null,
	) {
		super(message);
		this.name = "ApiError";
	}
}

export interface ClassifyRequest {
	title: string;
	body: string;
	genres: VocabEntry[];
	tags: VocabEntry[];
}

/**
 * Classify one note. Uses structured outputs rather than a tool call so the
 * response is guaranteed to parse, and leaves adaptive thinking on at low
 * effort — disabling thinking on Opus 5 has failure modes that aren't worth it
 * for the tokens saved on a task this small.
 */
export async function classifyNote(
	settings: CataloguerSettings,
	request: ClassifyRequest,
): Promise<Classification> {
	if (!settings.apiKey) {
		throw new ApiError("No Claude API key set. Add one in the Idea Cataloguer settings.", 0);
	}

	const instructions = SYSTEM_INSTRUCTIONS.replace("{{MAX_TAGS}}", String(settings.maxTags));
	const vocabulary = [
		renderVocab(request.genres, "genres"),
		"",
		renderVocab(request.tags, "tags"),
		"",
		settings.allowNewTerms
			? "You may introduce new terms when nothing above fits."
			: "Do NOT introduce new terms. Choose the closest fit from the lists above, even if it is imperfect.",
	].join("\n");

	const body = {
		model: settings.model,
		max_tokens: 16000,
		output_config: {
			effort: settings.effort,
			format: { type: "json_schema", schema: RESPONSE_SCHEMA },
		},
		system: [
			{ type: "text", text: instructions },
			// Breakpoint on the last system block caches instructions + vocabulary
			// together, so a batch run pays for this prefix roughly once.
			{ type: "text", text: vocabulary, cache_control: { type: "ephemeral" } },
		],
		messages: [
			{
				role: "user",
				content: `Note title: ${request.title}\n\n---\n${request.body}\n---`,
			},
		],
	};

	const response = await requestUrl({
		url: API_URL,
		method: "POST",
		contentType: "application/json",
		headers: {
			"x-api-key": settings.apiKey,
			"anthropic-version": API_VERSION,
		},
		body: JSON.stringify(body),
		throw: false,
	});

	if (response.status !== 200) {
		throw toApiError(response.status, response.text, response.headers);
	}

	const payload = response.json as AnthropicResponse;

	if (payload.stop_reason === "refusal") {
		const category = payload.stop_details?.category ?? "unspecified";
		throw new ApiError(`Claude declined to classify this note (${category}).`, 200);
	}

	const text = (payload.content ?? []).find((block) => block.type === "text")?.text;
	if (!text) {
		throw new ApiError("Claude returned no text content for this note.", 200);
	}

	try {
		return JSON.parse(text) as Classification;
	} catch {
		throw new ApiError("Could not parse Claude's response as JSON.", 200);
	}
}

function toApiError(
	status: number,
	text: string,
	headers: Record<string, string> | undefined,
): ApiError {
	let detail = text?.slice(0, 300) ?? "";
	try {
		const parsed = JSON.parse(text) as { error?: { message?: string } };
		if (parsed.error?.message) detail = parsed.error.message;
	} catch {
		// Non-JSON error body; the raw text is the best we have.
	}

	if (status === 401) {
		return new ApiError("Claude rejected the API key (401). Check it in settings.", status);
	}
	if (status === 429 || status >= 500) {
		const retryAfter = headers?.["retry-after"] ?? headers?.["Retry-After"];
		const seconds = retryAfter ? Number.parseFloat(retryAfter) : Number.NaN;
		const retryAfterMs = Number.isFinite(seconds) ? seconds * 1000 : null;
		return new ApiError(`Claude API ${status}: ${detail}`, status, retryAfterMs);
	}
	return new ApiError(`Claude API ${status}: ${detail}`, status);
}

export function isRetryable(error: unknown): error is ApiError {
	return error instanceof ApiError && (error.status === 429 || error.status >= 500);
}
