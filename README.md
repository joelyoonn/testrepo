# Idea Cataloguer

An Obsidian plugin that reads the ideas you write down and files them: one **genre** (what kind of thing the note is) and up to a handful of **tags** (what it's about), written into the note's frontmatter by the Claude API.

The point of difference is the vocabulary. The plugin keeps a list of every genre and tag your vault already uses, along with a one-line gloss of each, and sends that list with every request. Claude is told to reuse an existing term whenever one fits and to coin a new one only when nothing does — which is what stops a vault drifting into `ai-tools`, `ai-tooling`, and `aitools` as three separate tags.

## What it does to a note

```markdown
---
genre: product-idea
tags:
  - obsidian
  - personal-knowledge-management
  - claude-api
---

A plugin that reads my idea notes and files them by genre…
```

`tags` is merged, not overwritten — tags you added by hand survive; tags the plugin wrote on a previous run get replaced. Set the property names to whatever you like in settings, or point them at something other than `tags` if you'd rather keep them out of Obsidian's tag pane.

## Install

No release build is published, so install it from source into your vault:

```bash
git clone <this repo> idea-cataloguer
cd idea-cataloguer
npm install
npm run build
```

Then copy `main.js`, `manifest.json`, and `styles.css` into `<your vault>/.obsidian/plugins/idea-cataloguer/`, and enable **Idea Cataloguer** under Settings → Community plugins. For iterating on the plugin itself, `npm run dev` rebuilds on save — point the clone directly at that plugin folder and reload Obsidian to pick up changes.

Add your Claude API key in the plugin's settings tab, then run **Catalogue current note** from the command palette to check it end to end before turning it loose on the vault.

## Commands

| Command | What it does |
| --- | --- |
| Catalogue current note | Classifies the open note, skipping it if nothing changed since last time |
| Re-catalogue current note | Same, ignoring the unchanged-note cache |
| Catalogue all notes in scope | Batch run over every note the folder settings allow |
| Catalogue notes in the current note's folder | Batch run scoped to one folder |
| Rebuild vocabulary from existing frontmatter | Rescans the vault and rebuilds the term list from what notes actually carry |
| Browse vocabulary | Lists every genre and tag with usage counts; prune terms you don't want suggested again |
| Stop the running catalogue job | Available only while a batch run is going |

There's also a ribbon icon for the current note, and right-click entries on files and folders in the file explorer.

## Settings worth knowing about

- **Include / exclude folders** — leave include empty to cover the whole vault. Excluding `Templates` is almost always right.
- **Skip unchanged notes** — batch runs hash each note's body and skip anything already catalogued at that hash, so re-running over a large vault is cheap.
- **Let the vocabulary grow** — on by default. Turn it off once the vocabulary has settled and you want Claude to classify strictly into the existing terms.
- **Effort** — `low` is plenty for classification. Raise it if genres come out sloppy on unusual notes.
- **Catalogue notes as you save them** — off by default, deliberately: it spends tokens without you asking. When on, a note gets catalogued once you've stopped editing it for the configured idle period.
- **Parallel requests** — 3 by default. Rate-limited and server-error responses back off and retry up to three times; a 401 aborts the whole run rather than failing once per note.

## Cost

One request per note, with the instructions and vocabulary marked for prompt caching so a batch run pays for that prefix roughly once rather than per note. Notes are truncated at a configurable character limit (6,000 by default) before being sent. A first pass over a large vault is the expensive moment; after that the unchanged-note cache means you're only paying for notes you've actually edited.

## About the API key

The key is stored in `.obsidian/plugins/idea-cataloguer/data.json` inside your vault, in plain text — that's the only storage Obsidian gives a plugin. If your vault syncs to somewhere shared, or lives in a git repo, that file goes with it. Use a key scoped to this purpose so it can be revoked on its own.

## Development

```bash
npm run dev        # watch build
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production bundle
```

Source layout: `claude.ts` is the API call and response schema, `vocabulary.ts` is term normalisation and the controlled-vocabulary bookkeeping, `cataloguer.ts` decides what gets classified and writes frontmatter, and `main.ts` wires up commands, settings, and the auto-tag listener.
