# On-device collection suggestions: November 28, 2026

## Recommendation

Build a local Swift Expo module (`modules/gather-suggest`) instead of adopting a wrapper. It ranks in two stages:

1. **Baseline, all devices.** NaturalLanguage sentence embeddings and Vision feature prints give a nearest-collection shortlist.
2. **Rerank, iOS 26+ with Apple Intelligence.** Foundation Models chooses up to 3 of the top 8 collections. Guided generation restricts its output to known IDs, each with a one-line reason.

The Expo Modules API works on SDK 53 with the old architecture and carries over to the New Architecture unchanged, so no Expo upgrade is forced. Suggestions never file anything.

## Findings

**Foundation Models**
- **Devices:** iPhone 15 Pro, iPhone 16/17/Air, iPads with A17 Pro or M1+.
- **Context:** 4,096 tokens, shared by instructions, schema and output (8K on AFM 3 Core Advanced). Check `contextSize` on iOS 26.4+.
- **Output:** `@Generable` enforces JSON-representable schemas.
- **Availability:** `.deviceNotEligible`, `.appleIntelligenceNotEnabled` or `.modelNotReady`. iOS 27 removes the off switch.
- **Input:** text only on iOS 26. Image prompts need iOS 27 and Xcode 27.
- **Model updates:** no pinning; the model changes with the OS.
- **Speed:** on iPhone 15 Pro, about 0.6 ms per prompt token, then 30 tokens/s (Apple, 2024). Expect about 2–3 s per suggestion.

**Wrappers** (npm, today):
- `@react-native-ai/apple` 0.13.0 (Nov 11): most complete, but needs the New Architecture and AI SDK v7.
- `react-native-apple-llm` 1.0.16 (Jan 17): TurboModule, RN ≥ 0.80. Ruled out.
- `expo-apple-foundation-models` 1.2.0 (Jan 27): SDK 53+ with structured output, but stale.
- `expo-ai-kit` 0.19.0 (Nov 9): active, needs SDK 54+. Covers the LLM, Vision and embeddings. Best option after an upgrade.
- `@insidepics/expo-apple-intelligence` 0.3.1 (Oct 26): Vision only, plus plain-text LLM.

**Vision and NaturalLanguage.** All are available above the app's 15.5 deployment target:
- `VNClassifyImageRequest`, `VNRecognizeTextRequest` and `VNGenerateImageFeaturePrintRequest`: iOS 13+.
- `NLEmbedding.sentenceEmbedding`: iOS 14+. Apple recommends it for similarity, but it covers limited languages.

Baseline quality is unmeasured. Expect:
- **Feature prints:** strong for visually similar photos, weak for abstract themes.
- **Embeddings:** fine for descriptive collection names, poor for names like "vibes".

## Architecture

```ts
getCapabilities(): { llm: 'available'|'deviceNotEligible'|'appleIntelligenceNotEnabled'|'modelNotReady'|'osUnsupported', imagePrompts: boolean }
analyzeImage(uri): { labels: {id, confidence}[], ocrText: string, featurePrint: string /* base64 */ }
embedText(texts: string[]): string[]   // base64 Float32, cached in SQLite
suggestCollections(
  block: { kind: 'text'|'link'|'image', text?, title?, description?, imageUri? },
  collections: { id, name, exampleTitles: string[], exampleEmbeddings?: string[], exampleFeaturePrints?: string[] }[],
  opts?: { max?: number, useLLM?: boolean }
): { collectionId, score, reason, source: 'llm'|'text'|'image' }[]
```

How `suggestCollections` works:
1. **Photos become text.** Vision labels plus OCR text form the query.
2. **Baseline score.** Each collection scores the higher of name similarity and top-k example cosine, plus a feature-print kNN score for images.
3. **LLM rerank.** If available, an LLM session reranks the top 8. It returns `{picks:[{id, reason}]}`, max 3, with `id` limited to the candidates by `DynamicGenerationSchema(anyOf:)`. The prompt includes about 2 example titles per collection, under 1.5k tokens.
4. **Fallback.** If the LLM refuses or errors, the baseline results are returned.

Guard LLM code with `#if canImport(FoundationModels)` and `@available(iOS 26, *)`. Precompute the next 3 cards, `prewarm()`, and key cached vectors by OS version.

## Fallback tiers

- **A (deferred):** iOS 27 and an Xcode 27 build. Send the image directly in the prompt.
- **B:** iOS 26+ with Apple Intelligence ready. LLM rerank on Vision-derived text.
- **C:** all other devices, including iPhone 15 and older, Apple Intelligence off, or the model downloading. Baseline only.
- **Cold start:** collections with no examples match on name only. Hide suggestions below a score threshold.

## Toolchain and Expo upgrade

- **Requirement:** App Store uploads have needed Xcode 26 since April 28, 2026. Expo says SDK 53 *may* work and recommends 54+.
- **Current pipeline:** TestFlight accepted build 9 on September 15, so it likely already uses Xcode 26. Confirm.
- **fmt fix:** Xcode 26.4 breaks fmt 11.0.2 (RN 0.79). Set `FMT_USE_CONSTEVAL=0` in Podfile `post_install`.
- **Tiers B and C need no SDK upgrade.** Tier A needs Xcode 27, in practice SDK 58 (Oct 2026, RN 0.88).
- **Architecture cutoff:** SDK 54 is the last with the legacy architecture. SDK 55+ forces the New Architecture and drops `expo-av`.
- **Patched modules at risk:** `react-native-receive-sharing-intent`, the share-extension plugin (611-line patch), `react-native-hold-menu`, `react-native-mmkv` 2.x.
- Keep the upgrade separate from this feature.

## Open risks

- **Model drift:** OS updates can regress prompts. Re-run evals each iOS release.
- **Refusals:** guardrails may refuse benign content. Fall back silently.
- **Background:** iOS throttles background generation. Compute only while the deck is open.
- **Shortlist recall:** the LLM sees only 8 collections.
- **Unproven quality:** run a leave-one-out top-3 test on filed blocks first.
- **Unverified Expo facts:** expo.dev and callstack.com were blocked here. Expo facts come from search snippets.

## Effort (one developer)

| Work | Days |
|---|---|
| Module scaffold, capabilities, LLM rerank | 2 |
| Vision analysis, feature prints, embeddings | 1.5 |
| JS ranking, SQLite vector cache, backfill | 2 |
| Leave-one-out eval harness | 1 |
| Device matrix | 1 |
| **Total** | **~7.5** (+0.5–1 for the fmt fix; deck UI excluded) |

## Sources

- developer.apple.com/documentation/foundationmodels/detecting-available-apple-foundation-models (2026)
- developer.apple.com/documentation/updates/foundationmodels (Feb, Jun 2026)
- TN3193 context window, rev. 2026-03-31
- developer.apple.com/forums/thread/833642 (Jun 2026)
- machinelearning.apple.com/research/introducing-apple-foundation-models (Jun 2024)
- Apple Vision/NaturalLanguage symbol docs
- npm registry metadata, `@react-native-ai/apple` README (2026-11-28)
- expo.dev/blog/app-store-connect-minimum-sdk-26; expo.dev/changelog/sdk-55; expo.dev/changelog/sdk-58-beta (Sep 15 2026)
- github.com/fmtlib/fmt/issues/4740
