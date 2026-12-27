# Changelog

All notable changes to Gather will be documented in this file.

## [Unreleased]

### Added

- **Sync New Collections to Are.na**: Optional setting that creates and links a private Are.na channel for every new collection. Offline creations are linked once you're back online.
- **Search Everything**: Search now finds collections as well as items, and matches links, places, and collection names. Type several words in any order, filter by type, see why each result matched, and reuse recent searches.

### Fixed

- **Search Button**: The home screen has its search button back. The sort control had been covering it.
- **Collection Search**: Searching collections for a name with an apostrophe works again.
- **Multi-item saves**: Submitting several photos or notes at once no longer saves only the first one. Partial failures now show an alert instead of silently dropping items.
- **Resuming the app**: Lower memory use in long feeds so iOS is less likely to close Gather in the background, and Gather reopens the tab you were on.

### Changed

- **iOS Only**: Gather is now iOS-only. Android builds, config, and Android-specific code paths have been removed.

## [1.3.6] - 2026-08-04

### Added

- **Are.na Image Recovery**: Internal Dev Tools can find malformed Are.na image uploads, recreate them in the same channels, and show progress while Are.na processes each replacement.

## [1.3.5] - 2026-08-03

### Added

- **@ Mention Collections**: Type `@` in the texting view to trigger collection autocomplete. Select collections to add your content to multiple collections at once. Selected collections appear as removable chips above the input.
- **Text Feed Sorting**: Sort the texting feed by when an item was added or when it was most recently connected to any collection.

### Changed

- **Are.na Media Uploads**: Upload images and videos through the Are.na v3 presigned upload flow. Image content types and filename extensions are detected from the file bytes, including HEIC and HEIF.
- **Are.na Authentication**: Request write access when connecting an Are.na account.
- **Text as Media Title**: When uploading exactly one media file with text in the texting view, the text is now used as the title for the media file instead of creating a separate text block. This provides a more intuitive way to caption your photos and videos.
- **Android Onboarding**: The Android onboarding experience now matches iOS - the support/contribution prompt is no longer shown during initial setup. Users can contribute later after experiencing the app, via the support page or milestone prompts.
- **Collection Select UI**: Moved the "New Collection" button inline with the search bar for easier access.
- **Collection Context Indicator**: Moved collection selector from the header to near the input area. Shows "In: [collection name]" with a folder-open icon, making it clear which collection you're viewing. The @ mentioned collections appear alongside as "+" destinations.

### Fixed

- **Organize Scrolling**: Corrected three-column grid virtualization so every item remains available through the final row.
