# Changelog

All notable changes to Gather will be documented in this file.

## [Unreleased]

## [1.3.8] - Unreleased (TestFlight)

Build 9 went to TestFlight on 2026-09-15. The next build adds the October 14 fixes below.

### Added

- **Background Are.na Pulls**: Gather checks linked Are.na channels for new blocks in the background.
- **Block Search**: Search your saved blocks locally from the search tab.
- **Organize Previews**: Hold an item in the Organize grid to open a larger preview.

### Changed

- **Expo SDK 53**: Upgraded the app platform and moved storage to the new SQLite APIs.
- **Collection Picker**: Dismisses faster.

### Fixed

- **Saving Several Items**: Saving many blocks at once no longer fails with database busy errors.
- **Are.na Pulls**: One failing channel no longer stops the other channels from importing, and connection-only changes on Are.na now show up.
- **Search Punctuation**: Searches with apostrophes, `%` or `_` match literally.
- **Collection Item Counts**: The collection picker in the texting view shows item counts again instead of "undefined items".

## [1.3.7] - 2026-08-10

### Changed

- **Battery Use**: Less sync and media work while the app is idle, and offscreen videos release their resources.

### Fixed

- **All Collections Selection**: Selecting "All collections" works again.
- **Deleted Are.na Blocks**: Blocks deleted on Are.na are removed from their collections in Gather.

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
