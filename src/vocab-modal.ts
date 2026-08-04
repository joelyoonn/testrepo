import { App, Modal, Setting } from "obsidian";
import type IdeaCataloguerPlugin from "./main";
import type { VocabEntry } from "./types";
import { sortVocab } from "./vocabulary";

/**
 * Read-and-prune view of the controlled vocabulary. Removing a term here only
 * stops it being suggested — notes that already carry it are left alone, since
 * rewriting frontmatter across the vault is not something to do from a modal.
 */
export class VocabularyModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: IdeaCataloguerPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText("Vocabulary");
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.renderSection(contentEl, "Genres", this.plugin.data.genres);
		this.renderSection(contentEl, "Tags", this.plugin.data.tags);
	}

	private renderSection(parent: HTMLElement, title: string, vocab: VocabEntry[]): void {
		new Setting(parent).setName(title).setHeading();

		if (vocab.length === 0) {
			parent.createEl("p", {
				text: "Nothing here yet — catalogue a few notes, or rebuild from existing frontmatter.",
				cls: "idea-cataloguer-empty",
			});
			return;
		}

		for (const entry of sortVocab(vocab)) {
			new Setting(parent)
				.setName(entry.term)
				.setDesc(
					`${entry.count} note${entry.count === 1 ? "" : "s"}${entry.description ? ` — ${entry.description}` : ""}`,
				)
				.addExtraButton((button) => {
					button
						.setIcon("trash")
						.setTooltip("Stop suggesting this term")
						.onClick(async () => {
							const index = vocab.indexOf(entry);
							if (index >= 0) vocab.splice(index, 1);
							await this.plugin.savePluginData();
							this.render();
						});
				});
		}
	}
}
