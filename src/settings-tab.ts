import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type IdeaCataloguerPlugin from "./main";
import { VocabularyModal } from "./vocab-modal";

export class CataloguerSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: IdeaCataloguerPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.plugin.data.settings;
		const save = () => void this.plugin.savePluginData();

		containerEl.empty();

		new Setting(containerEl).setName("Claude API").setHeading();

		new Setting(containerEl)
			.setName("API key")
			.setDesc(
				"Stored in this vault's plugin data folder in plain text. Use a key scoped to this purpose, and don't sync it to a shared vault.",
			)
			.addText((text) => {
				text.inputEl.type = "password";
				text.inputEl.autocomplete = "off";
				text
					.setPlaceholder("sk-ant-…")
					.setValue(settings.apiKey)
					.onChange((value) => {
						settings.apiKey = value.trim();
						save();
					});
			});

		new Setting(containerEl)
			.setName("Model")
			.setDesc("Any current Claude model id. Opus 5 gives the most consistent vocabulary discipline.")
			.addDropdown((dropdown) => {
				dropdown
					.addOptions({
						"claude-opus-5": "Claude Opus 5",
						"claude-sonnet-5": "Claude Sonnet 5",
						"claude-haiku-4-5": "Claude Haiku 4.5",
					})
					.setValue(settings.model)
					.onChange((value) => {
						settings.model = value;
						save();
					});
			});

		new Setting(containerEl)
			.setName("Effort")
			.setDesc(
				"How much thinking Claude spends per note. Low is plenty for classification; raise it if genres come out sloppy.",
			)
			.addDropdown((dropdown) => {
				dropdown
					.addOptions({ low: "Low", medium: "Medium", high: "High" })
					.setValue(settings.effort)
					.onChange((value) => {
						settings.effort = value as typeof settings.effort;
						save();
					});
			});

		new Setting(containerEl).setName("What gets catalogued").setHeading();

		new Setting(containerEl)
			.setName("Include folders")
			.setDesc("Comma-separated vault paths. Leave empty to catalogue the whole vault.")
			.addTextArea((area) => {
				area
					.setPlaceholder("Ideas, Inbox/Fleeting")
					.setValue(settings.includeFolders.join(", "))
					.onChange((value) => {
						settings.includeFolders = parseFolderList(value);
						save();
					});
			});

		new Setting(containerEl)
			.setName("Exclude folders")
			.setDesc("Always skipped, even when listed above. Templates and daily notes are usual suspects.")
			.addTextArea((area) => {
				area
					.setPlaceholder("Templates, Archive")
					.setValue(settings.excludeFolders.join(", "))
					.onChange((value) => {
						settings.excludeFolders = parseFolderList(value);
						save();
					});
			});

		new Setting(containerEl)
			.setName("Skip unchanged notes")
			.setDesc("Batch runs only spend tokens on notes whose body changed since they were last catalogued.")
			.addToggle((toggle) => {
				toggle.setValue(settings.skipUnchanged).onChange((value) => {
					settings.skipUnchanged = value;
					save();
				});
			});

		new Setting(containerEl)
			.setName("Characters sent per note")
			.setDesc("Longer notes are truncated at this point. Most idea notes fit well inside the default.")
			.addSlider((slider) => {
				slider
					.setLimits(1000, 20000, 500)
					.setValue(settings.maxChars)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.maxChars = value;
						save();
					});
			});

		new Setting(containerEl)
			.setName("Parallel requests")
			.setDesc("Higher finishes a big vault faster but is likelier to hit rate limits.")
			.addSlider((slider) => {
				slider
					.setLimits(1, 8, 1)
					.setValue(settings.concurrency)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.concurrency = value;
						save();
					});
			});

		new Setting(containerEl).setName("Vocabulary").setHeading();

		new Setting(containerEl)
			.setName("Tags per note")
			.setDesc("Upper bound. Claude often uses fewer when a note is narrow.")
			.addSlider((slider) => {
				slider
					.setLimits(1, 10, 1)
					.setValue(settings.maxTags)
					.setDynamicTooltip()
					.onChange((value) => {
						settings.maxTags = value;
						save();
					});
			});

		new Setting(containerEl)
			.setName("Let the vocabulary grow")
			.setDesc(
				"On: Claude coins a new term when nothing existing fits. Off: it must pick the closest existing term, which freezes the vocabulary where it stands.",
			)
			.addToggle((toggle) => {
				toggle.setValue(settings.allowNewTerms).onChange((value) => {
					settings.allowNewTerms = value;
					save();
				});
			});

		new Setting(containerEl)
			.setName("Browse vocabulary")
			.setDesc("See every genre and tag the vault has accumulated, and prune the ones you don't want suggested again.")
			.addButton((button) => {
				button.setButtonText("Open").onClick(() => {
					new VocabularyModal(this.app, this.plugin).open();
				});
			});

		new Setting(containerEl)
			.setName("Rebuild from frontmatter")
			.setDesc("Rescans the notes in scope and rebuilds the vocabulary from what they actually carry. Use after bulk edits.")
			.addButton((button) => {
				button.setButtonText("Rebuild").onClick(async () => {
					const { genres, tags } = await this.plugin.cataloguer.rebuildVocabulary();
					new Notice(`Vocabulary rebuilt: ${genres} genres, ${tags} tags.`);
				});
			});

		new Setting(containerEl).setName("Frontmatter").setHeading();

		new Setting(containerEl)
			.setName("Genre property")
			.addText((text) => {
				text.setValue(settings.genreProperty).onChange((value) => {
					settings.genreProperty = value.trim() || "genre";
					save();
				});
			});

		new Setting(containerEl)
			.setName("Tags property")
			.setDesc('Use "tags" to feed Obsidian\'s own tag pane; anything else keeps them as a plain property.')
			.addText((text) => {
				text.setValue(settings.tagsProperty).onChange((value) => {
					settings.tagsProperty = value.trim() || "tags";
					save();
				});
			});

		new Setting(containerEl)
			.setName("Write a one-line summary")
			.addToggle((toggle) => {
				toggle.setValue(settings.writeSummary).onChange((value) => {
					settings.writeSummary = value;
					save();
					this.display();
				});
			});

		if (settings.writeSummary) {
			new Setting(containerEl)
				.setName("Summary property")
				.addText((text) => {
					text.setValue(settings.summaryProperty).onChange((value) => {
						settings.summaryProperty = value.trim() || "idea-summary";
						save();
					});
				});
		}

		new Setting(containerEl).setName("Automation").setHeading();

		new Setting(containerEl)
			.setName("Catalogue notes as you save them")
			.setDesc(
				"Off by default: this spends tokens without you asking. When on, a note is catalogued once you stop editing it.",
			)
			.addToggle((toggle) => {
				toggle.setValue(settings.autoTagOnSave).onChange((value) => {
					settings.autoTagOnSave = value;
					save();
					this.display();
				});
			});

		if (settings.autoTagOnSave) {
			new Setting(containerEl)
				.setName("Idle delay")
				.setDesc("Seconds of no edits before a note is sent off.")
				.addSlider((slider) => {
					slider
						.setLimits(10, 600, 10)
						.setValue(settings.autoTagDelaySeconds)
						.setDynamicTooltip()
						.onChange((value) => {
							settings.autoTagDelaySeconds = value;
							save();
						});
				});
		}

		new Setting(containerEl).setName("Maintenance").setHeading();

		const processedCount = Object.keys(this.plugin.data.processed).length;
		new Setting(containerEl)
			.setName("Clear the processed cache")
			.setDesc(
				`${processedCount} note${processedCount === 1 ? "" : "s"} remembered. Clearing makes the next batch run re-catalogue everything.`,
			)
			.addButton((button) => {
				button
					.setButtonText("Clear")
					.setWarning()
					.onClick(async () => {
						this.plugin.data.processed = {};
						await this.plugin.savePluginData();
						new Notice("Processed cache cleared.");
						this.display();
					});
			});
	}
}

function parseFolderList(value: string): string[] {
	return value
		.split(",")
		.map((part) => part.trim().replace(/^\/+|\/+$/g, ""))
		.filter(Boolean);
}
