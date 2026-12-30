# NoteDesk — OneNote, Goodnotes, Notability and PDF Converter

**English** · [简体中文](./README.md)

[**Open the free note converter**](https://gongzheng-bio.github.io/notedesk-web-converter/?lang=en)

Convert OneNote, MarginNote, Huawei Notes, Goodnotes, Notability, FreeNotes, StarNote and PDF files in your browser. Your notes stay on your device.

## Supported formats

Each format can be used as input or output. OneNote, StarNote, Huawei Notes and MarginNote export are experimental. For large files, convert one at a time on a computer and download each result promptly. File capacity depends on available memory and content. Unpacking notebooks and creating ZIP archives are still subject to a 256 MB limit.

| Format | File extension |
| --- | --- |
| Goodnotes | `.goodnotes`, backup `.zip` containing `.goodnotes` notebooks (import) |
| Notability | `.note` |
| <img src="./src/icons/starnote.png" width="20" alt=""> StarNote (experimental export) | `.note` |
| FreeNotes (自由笔记) | `.freenotes` |
| <img src="./src/icons/hinote.png" width="20" alt=""> Huawei Notes (华为笔记) | `.hinote` |
| PDF | `.pdf` |
| MarginNote (experimental) | `.marginpkg` |
| <img src="./src/icons/onenote.png" width="20" alt=""> OneNote (experimental export) | `.one` (input and output), `.onepkg` (input) |

## OneNote

- **Convert from OneNote.** Add a `.one` section or a single-volume `.onepkg` notebook, then choose an output format. Tables are converted to text and lines. Equations become text.
- **Convert to OneNote.** Choose **OneNote (experimental)**, add your source files, and choose a `.one` template from a newly created blank section. Download the `-OneNote.one` file and use **File → Open Section** in OneNote for Mac. The section opens read-only. Copy pages into an editable section to make changes.

Supported ink, text and pictures are written as separate objects. PDF paper becomes a background image. Fills are approximated as separate ink strokes, and some curves are kept as outline ink. Experimental section export currently omits attachments and recordings. When NoteDesk cannot determine how Goodnotes tape looks, add a companion PDF exported from the same notebook.

A 24-page native Goodnotes notebook converted in both directions in the browser and passed file readback. OneNote for Mac showed all 24 pages in the section list. Fill color, erasing, and saving and reopening still need verification for 1:1 fidelity. The icon comes from the [Microsoft OneNote macOS app](https://apps.apple.com/us/app/microsoft-onenote/id784801555).

## StarNote (.note)

A four-page native StarNote sample was exported to all six other formats in the browser. The converter reopened each output and recovered four pages. Visual comparison and editing of these exports in the target apps are pending.

Choose **StarNote (experimental)** to download a file ending in `-StarNote.note`. NoteDesk checks the archive structure to distinguish StarNote from Notability when either uses the `.note` extension. PDF backgrounds and basic objects have been checked by reading the exported archive. Import, display and editing in the StarNote client still require verification.

For notebooks with tape, choose StarNote and attach a PDF exported from the same Goodnotes notebook with all pages in order and the intended tape coverage. Only pages that need the tape appearance use the supplied PDF as their background. Objects on those pages cannot be edited individually.

## Huawei Notes (.hinote)

- **From Huawei Notes** — In Huawei Notes, choose **Export as HiNote**. Add the `.hinote` file to NoteDesk and choose Goodnotes, Notability, FreeNotes or PDF.
- **To Huawei Notes** — Choose **Huawei Notes (beta)**. By default, NoteDesk preserves layer order by merging some strokes into the background. Enable **Prefer editable Huawei ink (experimental)** to keep more strokes editable. They may cover text or images.

**Importing the generated files on Huawei devices remains unverified.** Keep the originals and test a small notebook before migrating a collection.

## MarginNote (.marginpkg, experimental)

- **From MarginNote** — Add a `.marginpkg` Study Set backup and choose PDF, Goodnotes, Notability, FreeNotes or Huawei Notes. Source PDFs become page backgrounds. Card text, some handwriting, mind map nodes and connectors are reconstructed where the source data can be read.
- **To MarginNote** — NoteDesk creates an experimental single document `.marginpkg` package. Text boxes are written as MarginNote cards. Handwriting and images remain on the PDF pages.
- Multi document Study Sets, independent media cards, recordings, native mind map objects and every database relationship are not fully preserved. Mind maps are rebuilt visually, so node positions can change and destination apps do not receive native MarginNote nodes.
- Browsers cannot reproduce the 64 bit document identifier created by MarginNote's native PDF importer. The first open may require **Relink source file** in MarginNote to choose the matching PDF.

**MarginNote conversion is for experiments and small migrations.** Keep the original `.marginpkg` and source notes. Check pages, text, handwriting, mind map connectors and editability in the destination app before migrating a collection.

## Convert your first notebook

The default language is Simplified Chinese. Select **English** at the top right or use the English link above.

1. Under **Convert to**, choose the format you want.
2. Click **Choose files** or drag your files into the box. You can change the output format for each file.
3. Click **Start conversion**, then **Download** or **Download all**.
4. Open the result in the destination app. Keep your original until you’ve checked the pages, handwriting and images.

## What stays editable?

- **Moving between note apps** — Some handwriting remains editable. Text and shapes may become part of the page background. Fonts and overlapping objects can look different.
- **Converting PDF to a notebook** — By default, you can write on each page while the original PDF stays in the background. The experimental **Extract editable PDF objects** option can extract some short text, simple lines and RGB images. Complex pages may stay as backgrounds.

## Free access

NoteDesk is a free project. Use the public version linked from this repository.
