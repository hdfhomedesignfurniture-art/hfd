# HFD AI Architect floor-plan validation

This is a local validation harness, not a real-world benchmark. No approved architectural fixture is currently included in this repository. Do not treat the synthetic evaluator tests as room-detection evidence.

## Required fixtures from the project owner

Provide source files only when their license permits development/testing or the owner has given explicit written consent. Required minimum set:

| Fixture ID | Exact source requested | Required coverage |
| --- | --- | --- |
| `apt-pdf-en` | Multi-page residential apartment PDF | English labels, at least 6 spaces, doors/windows, explicit dimensions and scale, page numbers retained |
| `apt-pdf-ar` | Residential apartment PDF with Arabic source labels | Arabic labels including diacritics or scan artifacts, multiple rooms, at least one uncertain or interrupted boundary |
| `apt-dxf` | DXF export of a residential plan, plus source CAD layer/unit notes | Multiple layers, declared units, room labels, doors/windows, an L-shaped or irregular room |
| `apt-scan` | Raster scan or photograph of a residential floor plan (PNG/JPG) | Low or mixed quality, interrupted wall lines, readable and unreadable text, source resolution |
| `open-plan` | Apartment or commercial plan with a connected open-plan area | Living/dining or reception/meeting space, clear evidence for whether it is one space or multiple spaces |

Across the set, include at least two drawing scales, one clearly multi-page document, one open-plan space, one non-rectangular room, and a plan with doors and windows. For every file, provide its SHA-256, source/publisher, license URL or written-permission reference, declared units/scale if known, and page/sheet count. Do not include customer names, addresses, title-block contact details, or other identifying information unless specifically approved.

The current image assets in `images/` are storefront/product imagery, not floor plans. The repository has no PDF, DXF, or DWG plans outside dependencies and backups. No real architecture was used to calculate metrics.

## Ground truth, independent of detections

Create `ground-truth/<fixtureId>.json` separately from the analyzer output. An architect or qualified plan reviewer must annotate the original drawing before seeing detector results. A second reviewer should independently check room counts and boundaries; disagreements must be adjudicated and recorded in `reviewNotes`. Never copy `rooms`, labels, or dimensions from the detector into the ground truth.

Ground-truth JSON shape:

```json
{
  "schemaVersion": 1,
  "fixtureId": "apt-pdf-en",
  "sourceSha256": "<64 lowercase hex characters>",
  "format": "PDF",
  "pageCount": 2,
  "coordinateSystem": "page-normalized-1000",
  "provenance": {
    "source": "publisher or owner",
    "licenseStatus": "open-license",
    "licenseUrl": "https://...",
    "permissionReference": null,
    "annotators": ["reviewer-1", "reviewer-2"],
    "reviewNotes": "Independent annotation; disagreements adjudicated."
  },
  "pages": [
    { "page": 1, "width": 2400, "height": 1700, "units": "m", "scale": "1:100" },
    { "page": 2, "width": 2400, "height": 1700, "units": "m", "scale": "1:100" }
  ],
  "rooms": [
    {
      "id": "p1-bedroom-1",
      "page": 1,
      "name": "Bedroom",
      "category": "bedroom",
      "sourceLabel": "BEDROOM 1",
      "openPlanGroup": null,
      "polygon": [[100, 100], [350, 100], [350, 400], [100, 400]]
    }
  ],
  "labels": [{ "id": "p1-label-1", "page": 1, "text": "BEDROOM 1" }],
  "dimensions": [{ "id": "p1-dim-1", "page": 1, "value": 4.2, "unit": "m", "type": "width" }],
  "openings": [{ "id": "p1-door-1", "page": 1, "kind": "door", "position": [350, 220] }],
  "failureReviews": []
}
```

Coordinates use the full source page/frame, from `[0,0]` top-left to `[1000,1000]` bottom-right. DXF must be transformed using the full drawing extents before annotation and detection comparison; record the transform and the original drawing units. Do not mix page coordinate frames. `openPlanGroup` records reviewer-established open-plan relationships, not a detector suggestion.

## Local analysis and privacy

Use an authorized local copy of each file. The analyzer reads the source directly and writes a JSON detection record; it does not upload the plan, access the project database, or call Vision AI:

```powershell
node scripts\analyze-floorplan-local.js --input validation\floorplans\private\apt-pdf-en.pdf --output validation\floorplans\detections\apt-pdf-en.json --fixture-id apt-pdf-en
```

Add `--skip-ocr` to avoid OCR model initialization. OCR runs locally using Tesseract; the first run may retrieve language model data if it is not cached, but the drawing itself is not sent to that service. In a strictly offline environment, pre-cache approved `eng` and `ara` language data before processing. The script enforces the 25 MB file limit and raster pixel limit, preserves only the source SHA-256 in its output, and does not copy the source file.

PDF pages are rendered locally. The pipeline also extracts bounded PDF.js operator-list geometry (paths, curves, paint metadata, transforms, clipping-path records and image placements), then emits review-only closed-path and labeled wall-network proposals in per-page normalized coordinates. This is not complete vector clipping or architectural wall classification; furniture, symbols, interrupted boundaries and room-like closed paths can still be mistaken or missed. PDF geometry extraction and proposals are synthetic-test verified only, not validated for real-plan accuracy. DXF proposals remain conservative and unverified; separate layouts, nested INSERT transforms and XREF contents are not fully resolved. Raster files use local grayscale normalization, thresholding, connected-component enclosure detection, contour tracing, and long-line candidates. These are review-only proposals, not validated room segmentation; open gaps are not closed and furniture, symbols, noise, and scan quality can distort or omit regions. DWG processing is disabled pending licensing approval.

The interactive project workflow stores files in HFD's configured private project storage. Do not use that workflow for a plan that must remain local-only. If using the hosted workflow, first obtain customer consent for storage and processing. The separate optional Vision AI action requires explicit per-request consent and sends the selected private page preview to the configured provider; do not enable or invoke it for this local benchmark.

## Evaluation

Run the local detector first, independently create and review the ground truth, then calculate metrics:

```powershell
node scripts\evaluate-floorplan-validation.js --ground-truth validation\floorplans\ground-truth\apt-pdf-en.json --detections validation\floorplans\detections\apt-pdf-en.json --output validation\floorplans\reports\apt-pdf-en.json
```

The evaluator rejects differing fixture IDs, SHA-256 hashes, coordinate systems, missing licensing/permission status, and invalid room polygons. Room precision/recall use one-to-one maximum-cardinality matching at polygon IoU >= 0.50. IoU is an estimate based on deterministic 512x512 cell-center sampling, not exact vector clipping. Report this resolution with results; close-to-threshold room matches and thin/curved boundaries require manual review.

Classification accuracy is measured only for spatially matched rooms. Label precision/recall requires exact normalized text on the same page (Unicode marks/diacritics, punctuation, and repeated spaces are normalized); it is not semantic accuracy or character error rate. Dimension values match on the same page/unit within `max(0.01 m, 1% of reference)`; mean absolute error is calculated only for matched values. Door/window matches require the same kind and page and a location within 12 normalized coordinate units. Duplicate predictions are extra rooms in same-page groups with IoU >= 0.95. Empty denominators return `null`, not invented percentages.

Detection JSON declares exactly one `detectorTier` (`local` or `vision`). Never combine local results and provider output in one file. A provider evaluation is a separate, explicitly consented experiment with its own detection JSON and repeatable provider/model metadata; it is not part of this local run.

The evaluator reports missed ground-truth room IDs and unmatched detections. Reviewers must add failure causes to `failureReviews` only after comparing the source drawing and ground truth; the evaluator cannot infer why a room was missed. Keep local plans, annotations, detections, and reports under the ignored directories listed in `.gitignore`; do not commit or share them without authorization.

## Provider status

The hosted application has optional Gemini vision analysis with optional OpenAI vision fallback, controlled by server configuration. The customer must affirmatively confirm external processing on the visual-analysis request; the server also checks that the user owns the project and that a private page preview exists. If no provider key is configured or a call fails, the result is unavailable/uncertain and local extraction remains intact. Provider analysis is not enabled by these validation scripts, and no provider calls were made for this phase. OpenAI may incur charges if configured; do not use it for the benchmark without separate approval.

## Workflow validation boundary

The local scripts validate parsing/export and metric calculation only. They do not sign in, create a hosted project, verify upload progress, exercise the customer UI, or prove that a saved design survives a live reload. Existing automated tests are offline tests and mocks. A live end-to-end customer workflow requires an approved test account, a non-sensitive licensed fixture, explicit storage/provider consent as applicable, and a controlled test environment.
