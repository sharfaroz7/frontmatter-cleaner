import { App, Plugin, PluginSettingTab, Setting, Modal, Notice, TFile } from "obsidian";

type RecordFormat = "table" | "colon" | "dataview";
type RecordLocation = "top" | "bottom" | "heading";

interface FrontmatterCleanerSettings {
	keepRecordByDefault: boolean;
	recordFormat: RecordFormat;
	recordLocation: RecordLocation;
	headingText: string;
	headingLevel: number;
}

const DEFAULT_SETTINGS: FrontmatterCleanerSettings = {
	keepRecordByDefault: false,
	recordFormat: "table",
	recordLocation: "bottom",
	headingText: "Removed Properties",
	headingLevel: 2,
};

interface FrontmatterEntry {
	key: string;
	displayValue: string;
	isEmpty: boolean;
}

interface RowRefs {
	row: HTMLElement;
	checkbox: HTMLInputElement;
}

export default class FrontmatterCleanerPlugin extends Plugin {
	settings: FrontmatterCleanerSettings = DEFAULT_SETTINGS;

	async onload() {
		await this.loadSettings();

		this.addSettingTab(new FrontmatterCleanerSettingTab(this.app, this));

		this.addRibbonIcon("list-checks", "Clean frontmatter properties", () => {
			this.openCleaner();
		});

		this.addCommand({
			id: "clean-frontmatter-properties",
			name: "Clean frontmatter properties of current file",
			callback: () => {
				this.openCleaner();
			},
		});
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	openCleaner() {
		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice("No active file.");
			return;
		}
		new PropertyCleanerModal(this.app, this, file).open();
	}
}

class FrontmatterCleanerSettingTab extends PluginSettingTab {
	plugin: FrontmatterCleanerPlugin;

	constructor(app: App, plugin: FrontmatterCleanerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Non-destructive deletion").setHeading();
		containerEl.createEl("p", {
			text: "When enabled from the cleaner modal, deleted properties are written into the note's body instead of being discarded.",
			cls: "setting-item-description",
		});

		new Setting(containerEl)
			.setName("Keep a record by default")
			.setDesc("Pre-check \"Keep a record\" when the cleaner modal opens.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.keepRecordByDefault).onChange(async (value) => {
					this.plugin.settings.keepRecordByDefault = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Default format")
			.setDesc("How removed properties are written into the note.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("table", "Markdown table")
					.addOption("colon", "property: value")
					.addOption("dataview", "property:: value")
					.setValue(this.plugin.settings.recordFormat)
					.onChange(async (value) => {
						this.plugin.settings.recordFormat = value as RecordFormat;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Default location")
			.setDesc("Where in the note removed properties are written.")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("top", "Top of note")
					.addOption("bottom", "Bottom of note")
					.addOption("heading", "Under a heading")
					.setValue(this.plugin.settings.recordLocation)
					.onChange(async (value) => {
						this.plugin.settings.recordLocation = value as RecordLocation;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Heading text")
			.setDesc("Used when location is set to \"Under a heading\". Created if not already present.")
			.addText((text) =>
				text.setValue(this.plugin.settings.headingText).onChange(async (value) => {
					this.plugin.settings.headingText = value.trim() || DEFAULT_SETTINGS.headingText;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Heading level")
			.setDesc("Heading level to use/create, from H1 to H6.")
			.addDropdown((dropdown) => {
				for (let level = 1; level <= 6; level++) {
					dropdown.addOption(String(level), `H${level}`);
				}
				dropdown.setValue(String(this.plugin.settings.headingLevel)).onChange(async (value) => {
					this.plugin.settings.headingLevel = Number(value);
					await this.plugin.saveSettings();
				});
			});
	}
}

class PropertyCleanerModal extends Modal {
	private plugin: FrontmatterCleanerPlugin;
	private file: TFile;
	private entries: FrontmatterEntry[] = [];
	private selected: Set<string> = new Set();
	private rowRefs: Map<string, RowRefs> = new Map();
	private deleteButton!: HTMLButtonElement;

	private keepRecord: boolean;
	private selectedFormat: RecordFormat;
	private selectedLocation: RecordLocation;

	constructor(app: App, plugin: FrontmatterCleanerPlugin, file: TFile) {
		super(app);
		this.plugin = plugin;
		this.file = file;
		this.keepRecord = plugin.settings.keepRecordByDefault;
		this.selectedFormat = plugin.settings.recordFormat;
		this.selectedLocation = plugin.settings.recordLocation;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("fmc-modal");

		const cache = this.app.metadataCache.getFileCache(this.file);
		const frontmatter = cache?.frontmatter;

		contentEl.createEl("h2", { text: "Frontmatter properties" });
		contentEl.createEl("p", { text: this.file.basename, cls: "fmc-filename" });

		const relevantKeys = frontmatter
			? Object.keys(frontmatter).filter((k) => k !== "position")
			: [];

		if (relevantKeys.length === 0) {
			contentEl.createEl("p", {
				text: "No frontmatter properties found in this file.",
			});
			return;
		}

		this.entries = relevantKeys.map((key) => {
			const value = frontmatter![key];
			return {
				key,
				displayValue: this.formatValue(value),
				isEmpty: this.isEmptyValue(value),
			};
		});

		this.renderToolbar(contentEl);

		const listEl = contentEl.createDiv({ cls: "fmc-list" });

		this.entries.forEach((entry) => {
			const row = listEl.createDiv({ cls: "fmc-row" });

			const checkbox = row.createEl("input", { type: "checkbox", cls: "fmc-checkbox" });
			checkbox.tabIndex = -1;

			const textWrap = row.createDiv({ cls: "fmc-text" });
			const keyLine = textWrap.createDiv({ cls: "fmc-key-line" });
			keyLine.createEl("span", { text: entry.key, cls: "fmc-key" });
			if (entry.isEmpty) {
				keyLine.createEl("span", { text: "Empty", cls: "fmc-badge fmc-badge-empty" });
			}
			textWrap.createEl("span", { text: entry.displayValue, cls: "fmc-value" });

			// The entire row is the tap target, not just the checkbox.
			row.addEventListener("click", () => {
				checkbox.checked = !checkbox.checked;
				this.handleToggle(entry.key, checkbox.checked, row);
			});

			this.rowRefs.set(entry.key, { row, checkbox });
		});

		this.renderRecordOptions(contentEl);

		const footer = contentEl.createDiv({ cls: "fmc-footer" });

		const cancelButton = footer.createEl("button", { text: "Cancel", cls: "fmc-cancel" });
		cancelButton.addEventListener("click", () => this.close());

		this.deleteButton = footer.createEl("button", {
			text: "Delete selected (0)",
			cls: "fmc-delete mod-warning",
		});
		this.deleteButton.disabled = true;
		this.deleteButton.addEventListener("click", () => {
			void this.deleteSelected();
		});
	}

	private renderToolbar(contentEl: HTMLElement) {
		const emptyCount = this.entries.filter((e) => e.isEmpty).length;

		const toolbar = contentEl.createDiv({ cls: "fmc-toolbar" });

		const allBtn = toolbar.createEl("button", { text: "Select all", cls: "fmc-chip" });
		allBtn.addEventListener("click", () => this.applyBulkSelection(() => true));

		const noneBtn = toolbar.createEl("button", { text: "Select none", cls: "fmc-chip" });
		noneBtn.addEventListener("click", () => this.applyBulkSelection(() => false));

		const emptyBtn = toolbar.createEl("button", {
			text: `Empty (${emptyCount})`,
			cls: "fmc-chip",
		});
		emptyBtn.disabled = emptyCount === 0;
		emptyBtn.addEventListener("click", () => this.applyBulkSelection((e) => e.isEmpty));
	}

	private renderRecordOptions(contentEl: HTMLElement) {
		const section = contentEl.createDiv({ cls: "fmc-record-section" });

		const toggleRow = section.createDiv({ cls: "fmc-record-toggle-row" });
		const toggleLabel = toggleRow.createEl("label", { cls: "fmc-record-toggle-label" });
		const toggleCheckbox = toggleLabel.createEl("input", { type: "checkbox" });
		toggleCheckbox.checked = this.keepRecord;
		toggleLabel.createSpan({ text: "Keep a record instead of just deleting" });

		const optionsRow = section.createDiv({ cls: "fmc-record-options" });
		optionsRow.toggleClass("is-hidden", !this.keepRecord);

		const formatSelect = optionsRow.createEl("select", { cls: "fmc-record-select" });
		formatSelect.createEl("option", { text: "Markdown table", value: "table" });
		formatSelect.createEl("option", { text: "property: value", value: "colon" });
		formatSelect.createEl("option", { text: "property:: value", value: "dataview" });
		formatSelect.value = this.selectedFormat;

		const locationSelect = optionsRow.createEl("select", { cls: "fmc-record-select" });
		locationSelect.createEl("option", { text: "Top of note", value: "top" });
		locationSelect.createEl("option", { text: "Bottom of note", value: "bottom" });
		const headingLabel = `Under heading "${"#".repeat(this.plugin.settings.headingLevel)} ${
			this.plugin.settings.headingText
		}"`;
		locationSelect.createEl("option", { text: headingLabel, value: "heading" });
		locationSelect.value = this.selectedLocation;

		toggleCheckbox.addEventListener("change", () => {
			this.keepRecord = toggleCheckbox.checked;
			optionsRow.toggleClass("is-hidden", !this.keepRecord);
		});

		formatSelect.addEventListener("change", () => {
			this.selectedFormat = formatSelect.value as RecordFormat;
		});

		locationSelect.addEventListener("change", () => {
			this.selectedLocation = locationSelect.value as RecordLocation;
		});
	}

	private applyBulkSelection(predicate: (entry: FrontmatterEntry) => boolean) {
		this.entries.forEach((entry) => {
			const refs = this.rowRefs.get(entry.key);
			if (!refs) return;

			const shouldSelect = predicate(entry);
			refs.checkbox.checked = shouldSelect;

			if (shouldSelect) {
				this.selected.add(entry.key);
				refs.row.addClass("is-selected");
			} else {
				this.selected.delete(entry.key);
				refs.row.removeClass("is-selected");
			}
		});
		this.updateDeleteButton();
	}

	private handleToggle(key: string, checked: boolean, row: HTMLElement) {
		if (checked) {
			this.selected.add(key);
			row.addClass("is-selected");
		} else {
			this.selected.delete(key);
			row.removeClass("is-selected");
		}
		this.updateDeleteButton();
	}

	private updateDeleteButton() {
		const count = this.selected.size;
		this.deleteButton.textContent = `Delete selected (${count})`;
		this.deleteButton.disabled = count === 0;
	}

	private formatValue(value: unknown): string {
		if (value === null || value === undefined) return "(empty)";
		if (Array.isArray(value)) {
			if (value.length === 0) return "(empty list)";
			return value.map((v) => String(v)).join(", ");
		}
		if (typeof value === "object") {
			const keys = Object.keys(value as object);
			return keys.length === 0 ? "(empty)" : JSON.stringify(value);
		}
		const str = String(value);
		if (str.trim().length === 0) return "(empty)";
		return str.length > 60 ? str.slice(0, 57) + "..." : str;
	}

	private isEmptyValue(value: unknown): boolean {
		if (value === null || value === undefined) return true;
		if (typeof value === "string") return value.trim().length === 0;
		if (Array.isArray(value)) return value.length === 0;
		if (typeof value === "object") return Object.keys(value as object).length === 0;
		return false;
	}

	private serializeValue(value: unknown): string {
		if (value === null || value === undefined) return "";
		if (Array.isArray(value)) return value.map((v) => String(v)).join(", ");
		if (typeof value === "object") return JSON.stringify(value);
		return String(value);
	}

	private escapeTableCell(text: string): string {
		return text.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
	}

	private escapeRegExp(text: string): string {
		return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	}

	private buildRecordBlock(records: { key: string; value: unknown }[]): string {
		switch (this.selectedFormat) {
			case "table": {
				const rows = records.map(
					(r) =>
						`| ${this.escapeTableCell(r.key)} | ${this.escapeTableCell(
							this.serializeValue(r.value)
						)} |`
				);
				return ["| Property | Value |", "| --- | --- |", ...rows].join("\n");
			}
			case "colon":
				return records.map((r) => `${r.key}: ${this.serializeValue(r.value)}`).join("\n");
			case "dataview":
				return records.map((r) => `${r.key}:: ${this.serializeValue(r.value)}`).join("\n");
		}
	}

	private async insertRecord(records: { key: string; value: unknown }[]) {
		const block = this.buildRecordBlock(records);
		let content = await this.app.vault.read(this.file);

		switch (this.selectedLocation) {
			case "top": {
				const fmMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
				const insertAt = fmMatch ? fmMatch[0].length : 0;
				content = content.slice(0, insertAt) + block + "\n\n" + content.slice(insertAt);
				break;
			}
			case "bottom": {
				content = content.replace(/\s+$/, "");
				content = content + "\n\n" + block + "\n";
				break;
			}
			case "heading": {
				const level = this.plugin.settings.headingLevel;
				const headingPrefix = "#".repeat(level);
				const headingText = this.plugin.settings.headingText;
				const headingLine = `${headingPrefix} ${headingText}`;
				const headingRegex = new RegExp(
					`^${headingPrefix}\\s+${this.escapeRegExp(headingText)}\\s*$`,
					"m"
				);
				const match = headingRegex.exec(content);
				if (match) {
					const insertAt = match.index + match[0].length;
					content = content.slice(0, insertAt) + "\n\n" + block + content.slice(insertAt);
				} else {
					content = content.replace(/\s+$/, "");
					content = content + `\n\n${headingLine}\n\n${block}\n`;
				}
				break;
			}
		}

		await this.app.vault.modify(this.file, content);
	}

	private async deleteSelected() {
		if (this.selected.size === 0) return;

		const keysToDelete = Array.from(this.selected);
		const deletedRecords: { key: string; value: unknown }[] = [];

		await this.app.fileManager.processFrontMatter(this.file, (fm: Record<string, unknown>) => {
			for (const key of keysToDelete) {
				deletedRecords.push({ key, value: fm[key] });
				delete fm[key];
			}
		});

		if (this.keepRecord) {
			await this.insertRecord(deletedRecords);
			this.plugin.settings.recordFormat = this.selectedFormat;
			this.plugin.settings.recordLocation = this.selectedLocation;
			await this.plugin.saveSettings();
		}

		new Notice(
			`Deleted ${keysToDelete.length} propert${keysToDelete.length === 1 ? "y" : "ies"}` +
				(this.keepRecord ? " (record kept)." : ".")
		);
		this.close();
	}

	onClose() {
		this.contentEl.empty();
		this.rowRefs.clear();
	}
}
