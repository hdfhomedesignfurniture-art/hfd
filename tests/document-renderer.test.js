"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { reconstructPdfBoundaryCandidates } = require("../server/services/document-renderer");
const { floorPlanAnalysis } = require("../server/services/hfd-designer");

function pdfLine(start, end, operatorIndex) {
  return {
    type: "pdf-path",
    source: { operatorIndex },
    paint: { stroke: true },
    subpaths: [{ points: [start, end], closed: false, hasCurves: false }]
  };
}

function pdfClosedPath(points, operatorIndex) {
  return {
    type: "pdf-path",
    source: { operatorIndex },
    paint: { stroke: true },
    subpaths: [{ points: [...points, points[0]], closed: true, hasCurves: false }]
  };
}

function twoRoomNetwork(gap = 0) {
  const top = 100;
  const bottom = 800;
  const left = 100;
  const middle = 500;
  const right = 900;
  return [
    pdfLine([left, top], [middle - gap, top], 1),
    pdfLine([middle + gap, top], [right, top], 2),
    pdfLine([left, bottom], [middle, bottom], 3),
    pdfLine([middle, bottom], [right, bottom], 4),
    pdfLine([left, top], [left, bottom], 5),
    pdfLine([middle, top + gap], [middle, bottom], 6),
    pdfLine([right, top], [right, bottom], 7)
  ];
}

function roomLabels() {
  return [
    { page: 1, label: "Kitchen", position: { x: 300, y: 450 } },
    { page: 1, label: "Bedroom", position: { x: 700, y: 450 } }
  ];
}

test("PDF wall graph closes adjacent rooms and associates page-space labels", () => {
  const result = reconstructPdfBoundaryCandidates(twoRoomNetwork(), roomLabels(), 1);
  const faces = result.candidates.filter(candidate => candidate.source.type === "PDF_WALL_NETWORK_FACE");

  assert.equal(faces.length, 2);
  assert.deepEqual(faces.map(face => face.source.architecturalLabelEvidenceCount), [1, 1]);
  assert.equal(result.diagnostics.extractedLineSegmentCount, 7);
  assert.equal(result.diagnostics.extractedRoomLabelCount, 2);
  assert.equal(result.diagnostics.coordinateSpace, "page-normalized-1000");
});

test("PDF wall graph snaps a small endpoint gap without changing the polygon thresholds", () => {
  const result = reconstructPdfBoundaryCandidates(twoRoomNetwork(0.2), roomLabels(), 1);
  const faces = result.candidates.filter(candidate => candidate.source.type === "PDF_WALL_NETWORK_FACE");

  assert.equal(faces.length, 2);
  assert.equal(result.diagnostics.network.rejectedForMissingWallOrLabelEvidence, 0);
});

test("closed PDF paths contribute their final stroke segment and duplicate outlines collapse", () => {
  const first = pdfClosedPath([[100, 100], [500, 100], [500, 800], [100, 800]], 10);
  const duplicate = pdfClosedPath([[100, 100], [500, 100], [500, 800], [100, 800]], 11);
  const result = reconstructPdfBoundaryCandidates([first, duplicate], [
    { page: 1, label: "Kitchen", position: { x: 300, y: 450 } }
  ], 1);

  assert.equal(result.diagnostics.extractedLineSegmentCount, 8);
  assert.equal(result.diagnostics.rejectedAsDuplicate, 1);
  assert.equal(result.candidates.length, 1);
});

test("invalid self-intersecting closed paths are rejected with a reason", () => {
  const result = reconstructPdfBoundaryCandidates([
    pdfClosedPath([[100, 100], [500, 800], [100, 800], [500, 100]], 20)
  ], [], 1);

  assert.equal(result.candidates.length, 0);
  assert.ok(result.diagnostics.rejectedByPolygonValidation >= 1);
});

test("irregular closed room polygons are retained when a recognized label is inside", () => {
  const result = reconstructPdfBoundaryCandidates([
    pdfClosedPath([[100, 100], [600, 100], [700, 400], [500, 700], [100, 600]], 30)
  ], [{ page: 1, label: "Living Room", position: { x: 400, y: 400 } }], 1);

  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].source.type, "PDF_CLOSED_PATH");
  assert.equal(result.candidates[0].recognizedLabelCount, 1);
});

test("non-room annotation text is not assigned as a room label", async () => {
  const analysis = await floorPlanAnalysis({
    buffer: Buffer.from("%PDF-test"),
    mime: "application/pdf",
    name: "annotated.pdf",
    processDocument: async () => ({
      buffer: Buffer.from("preview"),
      pageCount: 1,
      previewSize: { width: 1000, height: 1000 },
      pages: [{
        page: 1,
        imageSize: { width: 1000, height: 1000 },
        previewPlacement: { left: 0, top: 0, scale: 1 },
        textRegions: [{ text: "3000 mm", bounds: { left: 495, top: 495, right: 505, bottom: 505 } }],
        boundaryCandidates: [{
          points: [[100, 100], [900, 100], [900, 900], [100, 900]],
          confidence: 0.4,
          source: { coordinateSpace: "page-normalized-1000" }
        }]
      }]
    })
  });

  assert.equal(analysis.rooms.length, 1);
  assert.equal(analysis.rooms[0].extractedLabel, "");
  assert.equal(analysis.rooms[0].reviewRequired, true);
});

test("floor-plan analysis maps rotated multi-page room polygons to the combined preview", async () => {
  const makePage = ({ page, rotation, width, height, top, label }) => ({
    page,
    pageRotation: rotation,
    imageSize: { width, height },
    previewPlacement: { left: 20, top, scale: 0.5 },
    textRegions: [{
      text: label,
      bounds: {
        left: width * 0.29,
        right: width * 0.31,
        top: height * 0.49,
        bottom: height * 0.51
      }
    }],
    boundaryCandidates: [{
      points: [[100, 100], [500, 100], [500, 900], [100, 900]],
      confidence: 0.4,
      reviewRequired: true,
      source: { type: "PDF_CLOSED_PATH", coordinateSpace: "page-normalized-1000" }
    }]
  });
  const analysis = await floorPlanAnalysis({
    buffer: Buffer.from("%PDF-test"),
    mime: "application/pdf",
    name: "multi-page.pdf",
    processDocument: async () => ({
      buffer: Buffer.from("preview"),
      pageCount: 2,
      previewSize: { width: 1020, height: 1120 },
      pages: [
        makePage({ page: 1, rotation: 0, width: 1000, height: 500, top: 20, label: "Kitchen" }),
        makePage({ page: 2, rotation: 90, width: 500, height: 1000, top: 600, label: "Bedroom" })
      ]
    })
  });

  assert.deepEqual(analysis.rooms.map(room => room.page), [1, 2]);
  assert.deepEqual(analysis.rooms.map(room => room.extractedLabel), ["Kitchen", "Bedroom"]);
  assert.deepEqual(analysis.rooms[0].polygon[0], [70, 45]);
  assert.deepEqual(analysis.rooms[1].polygon[0], [45, 650]);
  assert.deepEqual(analysis.imageSize, { width: 1020, height: 1120 });
});
