const { createCanvas, loadImage } = require("@napi-rs/canvas");
const {
  classifyRoomLabel,
  deduplicateBoundaryCandidates,
  polygonArea,
  polygonIsSimple
} = require("./room-geometry");
const { recognizeImage, terminateOcrWorker } = require("./ocr");

const MAX_PDF_VECTOR_ELEMENTS = 10000;
const MAX_PDF_VECTOR_ELEMENTS_PER_PAGE = 1000;
const MAX_PDF_PATH_POINTS = 256;
const MAX_PDF_OPERATORS_PER_PAGE = 200000;

function cleanText(value, limit = 4000) {
  return String(value || "").replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").trim().slice(0, limit);
}

function pointTuple(point) {
  if (!point || typeof point !== "object") return null;
  const x = Number(point.x);
  const y = Number(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return [x, y];
}

function pointRecord(point) {
  const coordinates = pointTuple(point);
  if (!coordinates) return null;
  const z = point.z == null || point.z === "" ? null : Number(point.z);
  return { x: coordinates[0], y: coordinates[1], z: Number.isFinite(z) ? z : null };
}

function finiteNumber(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function limitedPointRecords(points, limit = 200) {
  const values = Array.isArray(points) ? points : [];
  return {
    count: values.length,
    truncated: values.length > limit,
    points: values.slice(0, limit).map(pointRecord).filter(Boolean)
  };
}

function linePoints(entity) {
  const points = Array.isArray(entity?.vertices)
    ? entity.vertices.slice(0, 2)
    : [entity?.startPoint, entity?.endPoint];
  return points.map(pointTuple).filter(Boolean);
}

function collectCadPoints(value, found = []) {
  if (!value || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    value.forEach(item => collectCadPoints(item, found));
    return found;
  }
  const point = pointTuple(value);
  if (point) found.push(point);
  for (const [key, child] of Object.entries(value)) {
    if (/^(x|y|z|id|handle|owner|type|bulge|flag)$/i.test(key)) continue;
    collectCadPoints(child, found);
  }
  return found;
}

function entityText(entity) {
  if (!entity || typeof entity !== "object") return [];
  const values = [];
  for (const key of ["text", "prompt", "tag", "value", "description"]) {
    if (typeof entity[key] === "string" && entity[key].trim()) values.push(entity[key].trim());
  }
  if (typeof entity.textValue === "string" && entity.textValue.trim()) values.push(entity.textValue.trim());
  return values;
}

function measureRegexText(text) {
  return cleanText(text || "").match(/(?:\d+(?:[.,]\d+)?)\s*(?:mm|cm|m|km|in|inch|inches|ft|feet|['"])/gi) || [];
}

function summarizeEntities(entities = []) {
  const counts = {};
  const layers = new Set();
  const annotations = [];
  const dimensions = [];
  const texts = [];
  for (const entity of entities || []) {
    const type = String(entity?.type || "UNKNOWN").toUpperCase();
    counts[type] = (counts[type] || 0) + 1;
    if (entity?.layer) layers.add(String(entity.layer));
    const foundText = entityText(entity);
    texts.push(...foundText);
    if (/DIMENSION/.test(type)) {
      const value = entity.measurement != null ? Number(entity.measurement) : null;
      dimensions.push({
        handle: cleanText(entity?.handle || entity?.id || "", 80) || null,
        text: foundText.join(" ") || (value != null ? String(value) : ""),
        measurement: Number.isFinite(value) ? value : null,
        type: type,
        layer: entity.layer || null
      });
    } else if (/TEXT|MTEXT|LEADER|ANNOTATION/.test(type) && foundText.length) {
      annotations.push({ text: foundText.join(" "), type, layer: entity.layer || null });
    }
  }
  const textCombined = [...texts, ...annotations.map(item => item.text)].join("\n");
  return {
    entityCounts: counts,
    layers: [...layers].sort(),
    annotations: annotations.slice(0, 300),
    dimensions: dimensions.slice(0, 500),
    texts: [...new Set(texts)].slice(0, 500),
    measurementsFound: [...new Set([
      ...dimensions.map(item => item.text).flatMap(measureRegexText),
      ...measureRegexText(textCombined)
    ])].slice(0, 500)
  };
}

function cadEntityRecord(entity, index, { blockName = null, coordinateSpace } = {}) {
  const type = String(entity?.type || "UNKNOWN").toUpperCase();
  const layer = cleanText(entity?.layer || "", 120) || null;
  const handle = cleanText(entity?.handle || entity?.id || String(index + 1), 80);
  const text = entityText(entity).join(" ").slice(0, 1000);
  const record = {
    source: {
      handle,
      type,
      layer,
      entityIndex: index,
      coordinateSpace: coordinateSpace || entity?.coordinateSpace
        || (blockName ? "block-local-drawing-units" : entity?.inPaperSpace ? "paper-space-drawing-units" : "model-space-drawing-units"),
      ...(entity?.inPaperSpace ? { paperSpace: true } : {}),
      ...(entity?.layout || entity?.layoutName ? { layout: cleanText(entity.layout || entity.layoutName, 120) } : {}),
      ...(entity?.originalHandle ? { originalHandle: cleanText(entity.originalHandle, 80) } : {}),
      ...(Array.isArray(entity?.insertChain) ? { insertChain: entity.insertChain.slice(0, 8) } : {}),
      ...(Array.isArray(entity?.transformMatrix) ? { transformMatrix: entity.transformMatrix.slice(0, 6) } : {}),
      ...(blockName ? { blockName: cleanText(blockName, 120) } : {})
    },
    text
  };

  if (type === "LINE") {
    record.points = linePoints(entity);
    record.points3d = (Array.isArray(entity.vertices) ? entity.vertices : [entity.startPoint, entity.endPoint])
      .map(pointRecord).filter(Boolean);
  } else if (["POLYLINE", "LWPOLYLINE"].includes(type)) {
    const vertices = Array.isArray(entity.vertices) ? entity.vertices : [];
    const points = vertices.map(vertex => pointTuple(vertex)).filter(Boolean);
    record.vertexCount = vertices.length;
    record.verticesTruncated = vertices.length > 200;
    record.points = points.slice(0, 200);
    record.vertices = vertices.slice(0, 200).map(vertex => ({
      position: pointRecord(vertex),
      bulge: finiteNumber(vertex.bulge),
      startWidth: finiteNumber(vertex.startWidth),
      endWidth: finiteNumber(vertex.endWidth)
    })).filter(vertex => vertex.position);
    record.closed = Boolean(entity.closed || entity.shape || (Number(entity.flag || 0) & 1));
    record.elevation = finiteNumber(entity.elevation);
    record.depth = finiteNumber(entity.depth);
    record.extrusionDirection = pointRecord(entity.extrusionDirection) || {
      x: finiteNumber(entity.extrusionDirectionX),
      y: finiteNumber(entity.extrusionDirectionY),
      z: finiteNumber(entity.extrusionDirectionZ)
    };
  } else if (type === "CIRCLE" || type === "ARC") {
    record.center = pointTuple(entity.centerPoint || entity.center);
    record.center3d = pointRecord(entity.centerPoint || entity.center);
    record.radius = finiteNumber(entity.radius);
    if (type === "ARC") {
      record.startAngle = finiteNumber(entity.startAngle);
      record.endAngle = finiteNumber(entity.endAngle);
    }
  } else if (type === "ELLIPSE") {
    record.center = pointRecord(entity.center);
    record.majorAxisEndPoint = pointRecord(entity.majorAxisEndPoint);
    record.axisRatio = finiteNumber(entity.axisRatio);
    record.startAngle = finiteNumber(entity.startAngle);
    record.endAngle = finiteNumber(entity.endAngle);
  } else if (type === "SPLINE") {
    const controlPoints = limitedPointRecords(entity.controlPoints);
    const fitPoints = limitedPointRecords(entity.fitPoints);
    record.controlPoints = controlPoints.points;
    record.controlPointCount = controlPoints.count;
    record.controlPointsTruncated = controlPoints.truncated;
    record.fitPoints = fitPoints.points;
    record.fitPointCount = fitPoints.count;
    record.fitPointsTruncated = fitPoints.truncated;
    record.knotValues = (Array.isArray(entity.knotValues) ? entity.knotValues : []).slice(0, 500);
    record.knotValuesCount = Array.isArray(entity.knotValues) ? entity.knotValues.length : 0;
    record.knotValuesTruncated = record.knotValuesCount > record.knotValues.length;
    for (const key of ["degreeOfSplineCurve", "numberOfKnots", "numberOfControlPoints", "numberOfFitPoints"]) {
      record[key] = finiteNumber(entity[key]);
    }
    for (const key of ["closed", "periodic", "rational", "planar", "linear"]) {
      record[key] = Boolean(entity[key]);
    }
    record.startTangent = pointRecord(entity.startTangent);
    record.endTangent = pointRecord(entity.endTangent);
    record.normalVector = pointRecord(entity.normalVector);
  } else if (type === "SOLID" || type === "3DFACE") {
    const points = limitedPointRecords(entity.points || entity.vertices);
    record.points = points.points;
    record.pointCount = points.count;
    record.pointsTruncated = points.truncated;
  } else if (/DIMENSION/.test(type)) {
    record.measurement = finiteNumber(entity.measurement);
  } else if (type === "INSERT") {
    record.blockName = cleanText(entity.name || entity.block || "", 120) || null;
    record.position = pointTuple(entity.position || entity.insertionPoint);
    record.position3d = pointRecord(entity.position || entity.insertionPoint);
    for (const key of ["xScale", "yScale", "zScale", "rotation", "columnCount", "rowCount", "columnSpacing", "rowSpacing"]) {
      record[key] = finiteNumber(entity[key]);
    }
    record.extrusionDirection = pointRecord(entity.extrusionDirection);
  } else if (/TEXT|MTEXT/.test(type)) {
    const position = entity.startPoint || entity.insertionPoint || entity.position;
    record.position = pointTuple(position);
    record.position3d = pointRecord(position);
  }
  return record;
}

function cadExtents(entities) {
  const points = [];
  for (const entity of entities || []) {
    points.push(...cadEntityPoints(entity));
  }
  if (!points.length) return null;
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function angleOnArc(angle, start, end) {
  const normalize = value => ((value % 360) + 360) % 360;
  const sweep = normalize(end - start);
  return normalize(angle - start) <= sweep + 1e-9;
}

function cadBulgeArcPoints(start, end, bulge) {
  const sweep = 4 * Math.atan(Number(bulge));
  const chordX = end[0] - start[0], chordY = end[1] - start[1];
  const chordLength = Math.hypot(chordX, chordY);
  if (!Number.isFinite(sweep) || Math.abs(sweep) <= 1e-8 || chordLength <= 1e-8) return [start, end];
  const offset = chordLength * (1 - Number(bulge) ** 2) / (4 * Number(bulge));
  const center = [
    (start[0] + end[0]) / 2 - chordY / chordLength * offset,
    (start[1] + end[1]) / 2 + chordX / chordLength * offset
  ];
  const radius = Math.hypot(start[0] - center[0], start[1] - center[1]);
  const startAngle = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const steps = Math.max(2, Math.min(72, Math.ceil(Math.abs(sweep) / (Math.PI / 36))));
  return Array.from({ length: steps + 1 }, (_, index) => {
    if (index === 0) return start;
    if (index === steps) return end;
    const angle = startAngle + sweep * index / steps;
    return [center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius];
  });
}

function cadPolylinePoints(entity) {
  const vertices = Array.isArray(entity?.vertices) ? entity.vertices : [];
  const points = vertices.map(pointTuple);
  if (points.length < 2 || points.some(point => !point)) return points.filter(Boolean);
  const closed = Boolean(entity.closed || entity.shape || (Number(entity.flag || 0) & 1));
  const segmentCount = closed ? points.length : points.length - 1;
  const expanded = [];
  for (let index = 0; index < segmentCount; index += 1) {
    const next = (index + 1) % points.length;
    const start = points[index], end = points[next];
    const bulge = finiteNumber(vertices[index]?.bulge) || 0;
    const arc = Math.abs(bulge) > 1e-8 ? cadBulgeArcPoints(start, end, bulge) : [start, end];
    expanded.push(...arc.slice(0, -1));
  }
  if (!closed) expanded.push(points.at(-1));
  return expanded;
}

function cadArcPoints(entity) {
  const center = pointTuple(entity?.centerPoint || entity?.center);
  const radius = finiteNumber(entity?.radius);
  const start = finiteNumber(entity?.startAngle), end = finiteNumber(entity?.endAngle);
  if (!center || !(radius > 0) || !Number.isFinite(start) || !Number.isFinite(end)) return [];
  let sweep = ((end - start) % 360 + 360) % 360;
  if (sweep === 0) sweep = 360;
  const steps = Math.max(2, Math.min(72, Math.ceil(sweep / 5)));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = (start + sweep * index / steps) * Math.PI / 180;
    return [center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius];
  });
}

function countArchitecturalLabelsInside(entities, polygon) {
  let count = 0;
  for (const entity of entities || []) {
    if (!/^(TEXT|MTEXT|ATTRIB|ATTDEF)$/.test(String(entity?.type || "").toUpperCase())) continue;
    const text = entityText(entity).join(" ");
    if (classifyRoomLabel(text).category === "unknown") continue;
    const point = pointTuple(entity.startPoint || entity.insertionPoint || entity.position);
    if (!point) continue;
    let inside = false;
    for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
      const [x, y] = polygon[index], [px, py] = polygon[previous];
      if ((y > point[1]) !== (py > point[1])
        && point[0] < ((px - x) * (point[1] - y)) / (py - y) + x) inside = !inside;
    }
    if (inside) count += 1;
  }
  return count;
}

function cadEntityPoints(entity, includeAnnotations = false) {
  const type = String(entity?.type || "").toUpperCase();
  if (type === "LINE") return linePoints(entity);
  if (["POLYLINE", "LWPOLYLINE"].includes(type)) {
    return cadPolylinePoints(entity);
  }
  if (["CIRCLE", "ARC"].includes(type)) {
    if (type === "ARC") return cadArcPoints(entity);
    const center = pointTuple(entity.centerPoint || entity.center);
    const radius = finiteNumber(entity.radius);
    if (!center || radius == null || radius <= 0) return center ? [center] : [];
    const angles = type === "CIRCLE"
      ? [0, 90, 180, 270]
      : [
        finiteNumber(entity.startAngle),
        finiteNumber(entity.endAngle),
        ...[0, 90, 180, 270].filter(angle => angleOnArc(angle, finiteNumber(entity.startAngle) || 0, finiteNumber(entity.endAngle) || 0))
      ].filter(Number.isFinite);
    return angles.map(angle => {
      const radians = angle * Math.PI / 180;
      return [center[0] + Math.cos(radians) * radius, center[1] + Math.sin(radians) * radius];
    });
  }
  if (includeAnnotations) {
    const points = [];
    collectCadPoints(entity, points);
    return points;
  }
  return [];
}

function closedBoundaryCandidates(entities, maxCandidates = 100) {
  const candidates = [];
  const excludedLayer = /dimension|dim-|annotation|text|door|window|furniture|hatch|center|axis|measure|guide|title|border|symbol/i;
  const allPoints = (entities || []).flatMap(entity => cadEntityPoints(entity));
  const extentArea = allPoints.length
    ? (Math.max(...allPoints.map(point => point[0])) - Math.min(...allPoints.map(point => point[0])))
      * (Math.max(...allPoints.map(point => point[1])) - Math.min(...allPoints.map(point => point[1])))
    : 0;
  for (const [index, entity] of (entities || []).entries()) {
    if (!["POLYLINE", "LWPOLYLINE"].includes(String(entity?.type || "").toUpperCase())) continue;
    if (excludedLayer.test(String(entity?.layer || ""))) continue;
    const record = cadEntityRecord(entity, index);
    const curved = (entity.vertices || []).some(vertex => Number(vertex.bulge || 0) !== 0);
    const points = cadPolylinePoints(entity);
    if (!record.closed || points.length < 3) continue;
    let doubledArea = 0;
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const current = points[pointIndex];
      const next = points[(pointIndex + 1) % points.length];
      doubledArea += current[0] * next[1] - next[0] * current[1];
    }
    const area = Math.abs(doubledArea) / 2;
    if (!Number.isFinite(doubledArea) || area < 1e-6
      || (extentArea > 0 && area < extentArea * 0.0005)) continue;
    const recognizedLabelCount = countArchitecturalLabelsInside(entities, points);
    const roomLayer = /room|space|area|مساحة|غرفة/i.test(String(entity.layer || ""));
    if (curved && !roomLayer && !recognizedLabelCount) continue;
    candidates.push({
      source: {
        ...record.source,
        candidateId: `closed-${record.source.handle || index + 1}`
      },
      points: points.slice(0, 512),
      vertexCount: points.length,
      verticesTruncated: points.length > 512,
      areaSquareDrawingUnits: area,
      curved,
      recognizedLabelCount,
      confidence: recognizedLabelCount ? 0.45 : roomLayer ? 0.35 : 0.2,
      reviewRequired: true
    });
    if (candidates.length >= maxCandidates) break;
  }
  return candidates;
}

function inferWallThicknessCandidates(entities = []) {
  const segments = [];
  const wallLayer = /wall|partition|mur|حائط|جدار/i;
  const excludedLayer = /dimension|annotation|text|door|window|furniture|hatch|center|axis|measure|guide/i;
  for (const [index, entity] of (entities || []).entries()) {
    const type = String(entity?.type || "").toUpperCase();
    const layer = String(entity?.layer || "");
    if (excludedLayer.test(layer) || !wallLayer.test(layer)) continue;
    if (type === "LINE") {
      const [start, end] = linePoints(entity);
      if (start && end) segments.push({ start, end, handle: entity.handle || String(index + 1) });
    } else if (["POLYLINE", "LWPOLYLINE"].includes(type)) {
      const points = (entity.vertices || []).map(pointTuple).filter(Boolean);
      for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
        segments.push({ start: points[pointIndex - 1], end: points[pointIndex], handle: entity.handle || String(index + 1) });
      }
    }
    if (segments.length >= 500) break;
  }
  if (segments.length < 2) return [];
  const coordinates = segments.flatMap(segment => [segment.start, segment.end]);
  const diagonal = Math.hypot(
    Math.max(...coordinates.map(point => point[0])) - Math.min(...coordinates.map(point => point[0])),
    Math.max(...coordinates.map(point => point[1])) - Math.min(...coordinates.map(point => point[1]))
  );
  if (!(diagonal > 0)) return [];
  const candidates = [];
  for (let first = 0; first < segments.length; first += 1) {
    const a = segments[first];
    const av = [a.end[0] - a.start[0], a.end[1] - a.start[1]];
    const al = Math.hypot(...av);
    if (!al) continue;
    for (let second = first + 1; second < segments.length; second += 1) {
      const b = segments[second];
      if (a.handle === b.handle) continue;
      const bv = [b.end[0] - b.start[0], b.end[1] - b.start[1]];
      const bl = Math.hypot(...bv);
      if (!bl || Math.abs((av[0] * bv[0] + av[1] * bv[1]) / (al * bl)) < 0.995) continue;
      const distance = Math.abs(av[0] * (b.start[1] - a.start[1]) - av[1] * (b.start[0] - a.start[0])) / al;
      if (distance < diagonal * 0.0005 || distance > diagonal * 0.05) continue;
      const axis = [av[0] / al, av[1] / al];
      const project = point => point[0] * axis[0] + point[1] * axis[1];
      const overlap = Math.min(Math.max(project(a.start), project(a.end)), Math.max(project(b.start), project(b.end)))
        - Math.max(Math.min(project(a.start), project(a.end)), Math.min(project(b.start), project(b.end)));
      if (overlap / Math.min(al, bl) < 0.8) continue;
      candidates.push({
        valueDrawingUnits: Number(distance.toPrecision(6)),
        sourceHandles: [String(a.handle), String(b.handle)],
        confidence: 0.3,
        verificationStatus: "needs_customer_review"
      });
      if (candidates.length >= 100) break;
    }
    if (candidates.length >= 100) break;
  }
  const unique = new Map(candidates.map(candidate => [candidate.valueDrawingUnits, candidate]));
  return [...unique.values()].slice(0, 20);
}

function polygonizeWallSegments(entities, maxCandidates = 100, diagnostics = {}) {
  const segments = [];
  const excludedLayer = /dimension|dim-|annotation|text|door|window|furniture|hatch|center|axis|measure|guide/i;
  const wallLayer = /(^|[-_ .])(wall|walls|partition|partitions|a-wall|s-wall|mur|murs|حائط|حوائط|جدار|جدران)([-_ .]|$)/i;
  let excludedEntityCount = 0;
  let unknownLayerSegmentCount = 0;
  let wallLayerSegmentCount = 0;
  for (const [index, entity] of (entities || []).entries()) {
    const type = String(entity?.type || "").toUpperCase();
    const layer = String(entity?.layer || "");
    if (excludedLayer.test(layer)) {
      excludedEntityCount += 1;
      continue;
    }
    const layerClass = wallLayer.test(layer) ? "architectural-wall-layer" : "unclassified-layer";
    if (layerClass === "architectural-wall-layer") wallLayerSegmentCount += 1;
    else unknownLayerSegmentCount += 1;
    if (type === "LINE") {
      const [start, end] = linePoints(entity);
      if (start && end) segments.push({ start, end, layerClass, source: cadEntityRecord(entity, index).source });
      continue;
    }
    if (type === "ARC") {
      if (layerClass !== "architectural-wall-layer") continue;
      const points = cadArcPoints(entity);
      for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
        segments.push({
          start: points[pointIndex - 1],
          end: points[pointIndex],
          layerClass,
          source: cadEntityRecord(entity, index).source
        });
      }
      continue;
    }
    if (!["POLYLINE", "LWPOLYLINE"].includes(type) || entity.closed || entity.shape || (Number(entity.flag || 0) & 1)) continue;
    const vertices = Array.isArray(entity.vertices) ? entity.vertices : [];
    if (vertices.some(vertex => Number(vertex.bulge || 0) !== 0)) continue;
    const points = cadPolylinePoints(entity);
    for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
      segments.push({
        start: points[pointIndex - 1],
        end: points[pointIndex],
        layerClass,
        source: cadEntityRecord(entity, index).source
      });
    }
  }
  diagnostics.inputSegmentCount = segments.length;
  diagnostics.excludedArchitecturalNonWallEntityCount = excludedEntityCount;
  diagnostics.unknownLayerEntityCount = unknownLayerSegmentCount;
  diagnostics.wallLayerEntityCount = wallLayerSegmentCount;
  diagnostics.closedFaceCount = 0;
  diagnostics.rejectedByPolygonValidation = 0;
  diagnostics.rejectedByAreaThreshold = 0;
  diagnostics.rejectedForMissingWallOrLabelEvidence = 0;
  if (segments.length < 3) return [];

  const coordinates = segments.flatMap(segment => [segment.start, segment.end]);
  const minX = Math.min(...coordinates.map(point => point[0]));
  const maxX = Math.max(...coordinates.map(point => point[0]));
  const minY = Math.min(...coordinates.map(point => point[1]));
  const maxY = Math.max(...coordinates.map(point => point[1]));
  const extentArea = (maxX - minX) * (maxY - minY);
  const diagonal = Math.hypot(maxX - minX, maxY - minY);
  const tolerance = Math.max(diagonal * 0.0005, 1e-6);
  if (!Number.isFinite(extentArea) || extentArea <= 0 || !Number.isFinite(tolerance)) return [];
  const filteredSegments = segments.filter(segment => {
    const length = Math.hypot(segment.end[0] - segment.start[0], segment.end[1] - segment.start[1]);
    return segment.layerClass === "architectural-wall-layer" || length >= diagonal * 0.0015;
  });
  diagnostics.shortUnclassifiedSegmentCount = segments.length - filteredSegments.length;
  const maxIntersectionSegments = 2000;
  const preparedSegments = filteredSegments.length > maxIntersectionSegments
    ? filteredSegments.slice().sort((a, b) => Number(b.layerClass === "architectural-wall-layer") - Number(a.layerClass === "architectural-wall-layer"))
      .slice(0, maxIntersectionSegments)
    : filteredSegments;
  diagnostics.segmentLimitApplied = filteredSegments.length > preparedSegments.length;
  diagnostics.processedSegmentCount = preparedSegments.length;

  const cuts = preparedSegments.map(() => [0, 1]);
  let intersectionCount = 0;
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  for (let first = 0; first < preparedSegments.length; first += 1) {
    const a = preparedSegments[first];
    const ar = [a.end[0] - a.start[0], a.end[1] - a.start[1]];
    for (let second = first + 1; second < preparedSegments.length; second += 1) {
      const b = preparedSegments[second];
      if (Math.max(a.start[0], a.end[0]) + tolerance < Math.min(b.start[0], b.end[0])
        || Math.max(b.start[0], b.end[0]) + tolerance < Math.min(a.start[0], a.end[0])
        || Math.max(a.start[1], a.end[1]) + tolerance < Math.min(b.start[1], b.end[1])
        || Math.max(b.start[1], b.end[1]) + tolerance < Math.min(a.start[1], a.end[1])) continue;
      const br = [b.end[0] - b.start[0], b.end[1] - b.start[1]];
      const denominator = cross(ar, br);
      if (Math.abs(denominator) <= tolerance * Math.max(Math.hypot(...ar), Math.hypot(...br), 1)) continue;
      const offset = [b.start[0] - a.start[0], b.start[1] - a.start[1]];
      const t = cross(offset, br) / denominator;
      const u = cross(offset, ar) / denominator;
      if (t < -1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) continue;
      cuts[first].push(Math.max(0, Math.min(1, t)));
      cuts[second].push(Math.max(0, Math.min(1, u)));
      if (t > 1e-8 && t < 1 - 1e-8 && u > 1e-8 && u < 1 - 1e-8) intersectionCount += 1;
    }
  }
  diagnostics.intersectionCount = intersectionCount;
  const splitSegments = preparedSegments.flatMap((segment, index) => {
    const ordered = [...new Set(cuts[index].sort((a, b) => a - b).map(value => Number(value.toFixed(10))))];
    const dx = segment.end[0] - segment.start[0];
    const dy = segment.end[1] - segment.start[1];
    return ordered.slice(1).map((endT, cutIndex) => {
      const startT = ordered[cutIndex];
      return {
        start: [segment.start[0] + dx * startT, segment.start[1] + dy * startT],
        end: [segment.start[0] + dx * endT, segment.start[1] + dy * endT],
        layerClass: segment.layerClass,
        source: segment.source
      };
    });
  });
  const nodes = [];
  const nodeBuckets = new Map();
  const edges = [];
  const getNode = point => {
    const gridX = Math.floor(point[0] / tolerance);
    const gridY = Math.floor(point[1] / tolerance);
    for (let x = gridX - 1; x <= gridX + 1; x += 1) {
      for (let y = gridY - 1; y <= gridY + 1; y += 1) {
        for (const index of nodeBuckets.get(`${x},${y}`) || []) {
          if (Math.hypot(nodes[index][0] - point[0], nodes[index][1] - point[1]) <= tolerance) return index;
        }
      }
    }
    const index = nodes.length;
    nodes.push([point[0], point[1]]);
    const key = `${gridX},${gridY}`;
    nodeBuckets.set(key, [...(nodeBuckets.get(key) || []), index]);
    return index;
  };
  for (const segment of splitSegments) {
    const start = getNode(segment.start);
    const end = getNode(segment.end);
    if (start !== end) edges.push({ start, end, source: segment.source });
  }
  const adjacency = nodes.map(() => []);
  const directedEdges = [];
  const edgeKeys = new Set();
  for (const edge of edges) {
    const key = edge.start < edge.end ? `${edge.start}:${edge.end}` : `${edge.end}:${edge.start}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    for (const [from, to] of [[edge.start, edge.end], [edge.end, edge.start]]) {
      const id = directedEdges.length;
      directedEdges.push({ id, from, to, next: -1, source: edge.source });
      adjacency[from].push({ to, id, angle: Math.atan2(nodes[to][1] - nodes[from][1], nodes[to][0] - nodes[from][0]) });
    }
  }
  for (const neighbors of adjacency) neighbors.sort((a, b) => a.angle - b.angle);
  for (const directed of directedEdges) {
    const reverse = adjacency[directed.to].findIndex(neighbor => neighbor.to === directed.from);
    if (reverse < 0 || !adjacency[directed.to].length) continue;
    directed.next = adjacency[directed.to][(reverse + adjacency[directed.to].length - 1) % adjacency[directed.to].length].id;
  }

  const visited = new Set();
  const candidates = [];
  let unclassifiedClosedFaceCount = 0;
  for (const initial of directedEdges) {
    if (visited.has(initial.id) || initial.next < 0) continue;
    const points = [];
    const sourceEntities = [];
    let current = initial.id;
    for (let steps = 0; steps <= directedEdges.length; steps += 1) {
      if (visited.has(current)) break;
      visited.add(current);
      const edge = directedEdges[current];
      points.push(nodes[edge.from]);
      if (edge.source) sourceEntities.push(edge.source);
      current = edge.next;
      if (current === initial.id) break;
    }
    if (current !== initial.id || points.length < 3) continue;
    diagnostics.closedFaceCount += 1;
    if (!polygonIsSimple(points)) {
      diagnostics.rejectedByPolygonValidation += 1;
      continue;
    }
    let doubledArea = 0;
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const currentPoint = points[pointIndex];
      const nextPoint = points[(pointIndex + 1) % points.length];
      doubledArea += currentPoint[0] * nextPoint[1] - nextPoint[0] * currentPoint[1];
    }
    const area = doubledArea / 2;
    if (area <= Math.max(tolerance * tolerance * 4, extentArea * 0.0001) || area >= extentArea * 0.95) {
      diagnostics.rejectedByAreaThreshold += 1;
      continue;
    }
    const hasWallLayerEvidence = sourceEntities.some(source => wallLayer.test(String(source.layer || "")));
    const labelEvidenceCount = countArchitecturalLabelsInside(entities, points);
    if (!hasWallLayerEvidence && !labelEvidenceCount) {
      unclassifiedClosedFaceCount += 1;
      diagnostics.rejectedForMissingWallOrLabelEvidence += 1;
      continue;
    }
    const allEntityHandles = [...new Set(sourceEntities.map(source => source.handle).filter(Boolean))].sort();
    const entityIndexes = [...new Set(sourceEntities.map(source => source.entityIndex).filter(Number.isInteger))].sort((a, b) => a - b);
    const candidateId = `wall-network-${candidates.length + 1}`;
    candidates.push({
      source: {
        candidateId,
        handle: null,
        type: "POLYGONIZED_WALL_SEGMENTS",
        layer: null,
        wallLayerEvidence: hasWallLayerEvidence,
        architecturalLabelEvidenceCount: labelEvidenceCount,
        entityHandles: allEntityHandles.slice(0, 50),
        entityHandleCount: allEntityHandles.length,
        entityHandlesTruncated: allEntityHandles.length > 50,
        entityIndexes: entityIndexes.slice(0, 50),
        entityIndexCount: entityIndexes.length,
        entityIndexesTruncated: entityIndexes.length > 50
      },
      points: points.map(point => point.slice(0, 2)),
      vertexCount: points.length,
      verticesTruncated: false,
      areaSquareDrawingUnits: area,
      confidence: hasWallLayerEvidence ? 0.35 : 0.3,
      reviewRequired: true
    });
    if (candidates.length >= maxCandidates) break;
  }
  diagnostics.unclassifiedClosedFaceCount = unclassifiedClosedFaceCount;
  return candidates;
}

function pdfMatrixMultiply(left, right) {
  const [a, b, c, d, e, f] = left;
  const [g, h, i, j, k, l] = right;
  return [
    a * g + c * h, b * g + d * h,
    a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f
  ];
}

function pdfMatrixPoint(matrix, point) {
  const [a, b, c, d, e, f] = matrix;
  return [a * point[0] + c * point[1] + e, b * point[0] + d * point[1] + f];
}

function pdfPathDrawData(data, matrix, viewport) {
  const subpaths = [];
  let current = null;
  let dataIndex = 0;
  let commandCount = 0;
  let truncated = false;
  const readPoint = () => {
    const point = [Number(data[dataIndex++]), Number(data[dataIndex++])];
    if (!point.every(Number.isFinite)) throw new Error("PDF path contains non-finite coordinates.");
    return point;
  };
  const addPoint = (path, point) => {
    if (path.points.length >= MAX_PDF_PATH_POINTS) {
      truncated = true;
      return;
    }
    const viewportPoint = viewport.convertToViewportPoint(point[0], point[1]);
    path.points.push([
      Math.max(0, Math.min(1000, viewportPoint[0] * 1000 / viewport.width)),
      Math.max(0, Math.min(1000, viewportPoint[1] * 1000 / viewport.height))
    ]);
  };
  const moveTo = point => {
    current = {
      points: [],
      originalCommands: [],
      transformedCommands: [],
      closed: false,
      hasCurves: false
    };
    subpaths.push(current);
    const transformed = pdfMatrixPoint(matrix, point);
    current.originalCommands.push({ op: "moveTo", point });
    current.transformedCommands.push({ op: "moveTo", point: transformed });
    addPoint(current, transformed);
  };
  const lineTo = point => {
    if (!current) moveTo(point);
    else {
      const transformed = pdfMatrixPoint(matrix, point);
      current.originalCommands.push({ op: "lineTo", point });
      current.transformedCommands.push({ op: "lineTo", point: transformed });
      addPoint(current, transformed);
    }
  };
  while (dataIndex < (data?.length || 0)) {
    const operation = Number(data[dataIndex++]);
    if (++commandCount > 20000) {
      truncated = true;
      break;
    }
    if (operation === 0) {
      moveTo(readPoint());
    } else if (operation === 1) {
      lineTo(readPoint());
    } else if (operation === 2) {
      if (!current) throw new Error("PDF cubic curve has no starting point.");
      const control1 = readPoint(), control2 = readPoint(), end = readPoint();
      const start = current.transformedCommands.at(-1)?.point;
      const transformed = [control1, control2, end].map(point => pdfMatrixPoint(matrix, point));
      current.originalCommands.push({ op: "curveTo", points: [control1, control2, end] });
      current.transformedCommands.push({ op: "curveTo", points: transformed });
      current.hasCurves = true;
      for (let step = 1; step <= 12; step += 1) {
        const t = step / 12, inverse = 1 - t;
        const point = [
          inverse ** 3 * start[0] + 3 * inverse ** 2 * t * transformed[0][0] + 3 * inverse * t ** 2 * transformed[1][0] + t ** 3 * transformed[2][0],
          inverse ** 3 * start[1] + 3 * inverse ** 2 * t * transformed[0][1] + 3 * inverse * t ** 2 * transformed[1][1] + t ** 3 * transformed[2][1]
        ];
        addPoint(current, point);
      }
    } else if (operation === 3) {
      if (!current) throw new Error("PDF quadratic curve has no starting point.");
      const control = readPoint(), end = readPoint();
      const start = current.transformedCommands.at(-1)?.point;
      const transformed = [control, end].map(point => pdfMatrixPoint(matrix, point));
      current.originalCommands.push({ op: "quadraticCurveTo", points: [control, end] });
      current.transformedCommands.push({ op: "quadraticCurveTo", points: transformed });
      current.hasCurves = true;
      for (let step = 1; step <= 12; step += 1) {
        const t = step / 12, inverse = 1 - t;
        addPoint(current, [
          inverse ** 2 * start[0] + 2 * inverse * t * transformed[0][0] + t ** 2 * transformed[1][0],
          inverse ** 2 * start[1] + 2 * inverse * t * transformed[0][1] + t ** 2 * transformed[1][1]
        ]);
      }
    } else if (operation === 4) {
      if (current?.points.length > 2) {
        current.closed = true;
        const first = current.points[0], last = current.points[current.points.length - 1];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6) {
          if (current.points.length < MAX_PDF_PATH_POINTS) current.points.push(first);
          else truncated = true;
        }
        current.originalCommands.push({ op: "closePath" });
        current.transformedCommands.push({ op: "closePath" });
      }
    } else {
      throw new Error(`Unsupported PDF path drawing operator ${operation}.`);
    }
  }
  for (const path of subpaths) {
    path.originalCommands = path.originalCommands.slice(0, MAX_PDF_PATH_POINTS * 2);
    path.transformedCommands = path.transformedCommands.slice(0, MAX_PDF_PATH_POINTS * 2);
  }
  return { subpaths, commandCount, truncated };
}

function pdfPathAreaFraction(points) {
  const area = polygonArea(points);
  return Number.isFinite(area) ? area / 1_000_000 : 0;
}

function pointInNormalizedPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const [x, y] = polygon[index], [px, py] = polygon[previous];
    if ((y > point[1]) !== (py > point[1])
      && point[0] < ((px - x) * (point[1] - y)) / ((py - y) || Number.EPSILON) + x) inside = !inside;
  }
  return inside;
}

function reconstructPdfBoundaryCandidates(vectorGeometry = [], labels = [], page = 1) {
  const candidates = [];
  const lineEntities = [];
  const diagnostics = {
    vectorOperatorCount: 0,
    extractedPathCount: (vectorGeometry || []).filter(geometry => geometry.type === "pdf-path").length,
    extractedLineSegmentCount: 0,
    wallLikeSegmentCount: 0,
    textRegionCount: labels.length,
    extractedRoomLabelCount: 0,
    coordinateSpace: "page-normalized-1000",
    bounds: null,
    closedBoundaryCandidates: 0,
    openPathCount: 0,
    truncatedPathCount: 0,
    candidatesBeforeValidation: 0,
    rejectedByPolygonValidation: 0,
    rejectedByAreaThreshold: 0,
    rejectedByMissingWallOrLabelEvidence: 0
  };
  const labelEntities = labels
    .filter(label => Number(label.page) === Number(page) && label.position)
    .map((label, index) => ({
      type: "TEXT",
      handle: `pdf-label-${index + 1}`,
      text: label.sourceText || label.label || "",
      position: { x: Number(label.position.x), y: Number(label.position.y) }
    }));
  for (const geometry of vectorGeometry) {
    if (geometry.type !== "pdf-path") continue;
    for (const [subpathIndex, subpath] of (geometry.subpaths || []).entries()) {
      const sourcePoints = subpath.points || [];
      const points = sourcePoints.length > 3
        && Math.hypot(sourcePoints[0][0] - sourcePoints.at(-1)[0], sourcePoints[0][1] - sourcePoints.at(-1)[1]) <= 1e-6
        ? sourcePoints.slice(0, -1)
        : sourcePoints;
      if (points.length < 2) continue;
      if (geometry.paint?.stroke && !subpath.hasCurves) {
        const segmentCount = subpath.closed ? points.length : points.length - 1;
        for (let index = 0; index < segmentCount; index += 1) {
          const start = points[index], end = points[(index + 1) % points.length];
          if (Math.hypot(end[0] - start[0], end[1] - start[1]) < 0.1) continue;
          lineEntities.push({
            type: "LINE",
            handle: `pdf-op-${geometry.source.operatorIndex}-subpath-${subpathIndex}-segment-${index}`,
            startPoint: { x: start[0], y: start[1] },
            endPoint: { x: end[0], y: end[1] },
            layer: "0"
          });
        }
      }
      if (!subpath.closed || subpath.truncated) {
        if (!subpath.closed) diagnostics.openPathCount += 1;
        if (subpath.truncated) diagnostics.truncatedPathCount += 1;
        continue;
      }
      if (points.length < 4) continue;
      diagnostics.closedBoundaryCandidates += 1;
      diagnostics.candidatesBeforeValidation += 1;
      if (!polygonIsSimple(points)) {
        diagnostics.rejectedByPolygonValidation += 1;
        continue;
      }
      const areaFraction = pdfPathAreaFraction(points);
      if (areaFraction < 0.001 || areaFraction > 0.55) {
        diagnostics.rejectedByAreaThreshold += 1;
        continue;
      }
      const containedLabels = labelEntities.filter(label =>
        classifyRoomLabel(entityText(label).join(" ")).category !== "unknown"
        && pointInNormalizedPolygon([label.position.x, label.position.y], points)
      );
      if (!containedLabels.length) {
        diagnostics.rejectedByMissingWallOrLabelEvidence += 1;
        continue;
      }
      candidates.push({
        source: {
          type: "PDF_CLOSED_PATH",
          candidateId: `pdf-${page}-op-${geometry.source.operatorIndex}-${subpathIndex}`,
          operatorIndex: geometry.source.operatorIndex,
          page,
          coordinateSpace: "page-normalized-1000",
          sourceReference: geometry.source.sourceReference || null,
          curved: Boolean(subpath.hasCurves)
        },
        points,
        areaSquareNormalizedUnits: polygonArea(points),
        recognizedLabelCount: containedLabels.length,
        confidence: containedLabels.length ? 0.45 : subpath.hasCurves ? 0.2 : 0.25,
        reviewRequired: true,
        uncertainty: containedLabels.length
          ? null
          : "Closed PDF vector geometry may be a symbol or furniture rather than a room; customer verification is required."
      });
    }
  }
  const networkDiagnostics = {};
  diagnostics.extractedLineSegmentCount = lineEntities.length;
  diagnostics.wallLikeSegmentCount = 0;
  const linePointsForBounds = lineEntities.flatMap(linePoints);
  if (linePointsForBounds.length) {
    const xs = linePointsForBounds.map(point => point[0]);
    const ys = linePointsForBounds.map(point => point[1]);
    diagnostics.bounds = {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys)
    };
  }
  const networkCandidates = polygonizeWallSegments([...lineEntities, ...labelEntities], 100, networkDiagnostics)
    .map((candidate, index) => ({
      ...candidate,
      source: {
        ...candidate.source,
        type: "PDF_WALL_NETWORK_FACE",
        candidateId: `pdf-${page}-wall-face-${index + 1}`,
        page,
        coordinateSpace: "page-normalized-1000",
        evidenceType: "unclassified-vector-lines"
      },
      confidence: candidate.source?.architecturalLabelEvidenceCount ? 0.35 : 0.2,
      uncertainty: "Wall reconstruction uses unclassified PDF strokes and a contained room label; this is a review-only candidate."
    }));
  diagnostics.candidatesBeforeValidation += networkDiagnostics.closedFaceCount || 0;
  diagnostics.rejectedByPolygonValidation += networkDiagnostics.rejectedByPolygonValidation || 0;
  diagnostics.rejectedByAreaThreshold += networkDiagnostics.rejectedByAreaThreshold || 0;
  diagnostics.rejectedByMissingWallOrLabelEvidence += networkDiagnostics.rejectedForMissingWallOrLabelEvidence || 0;
  diagnostics.wallLikeSegmentCount = networkDiagnostics.wallLayerEntityCount || 0;
  diagnostics.network = networkDiagnostics;
  diagnostics.extractedRoomLabelCount = labelEntities.filter(label =>
    classifyRoomLabel(entityText(label).join(" ")).category !== "unknown"
  ).length;
  const allCandidates = [...candidates, ...networkCandidates];
  diagnostics.finalCandidateCount = allCandidates.length;
  const deduplicated = deduplicateBoundaryCandidates(allCandidates);
  diagnostics.rejectedAsDuplicate = allCandidates.length - deduplicated.length;
  return {
    candidates: deduplicated.slice(0, 100),
    diagnostics
  };
}

function extractPdfVectorGeometry(operatorList, ops, viewport, page, maxElements = MAX_PDF_VECTOR_ELEMENTS_PER_PAGE, labels = []) {
  const fnArray = operatorList?.fnArray || [];
  const argsArray = operatorList?.argsArray || [];
  const warnings = [];
  const elements = [];
  const counts = { paths: 0, lines: 0, curves: 0, rectangles: 0, clips: 0, images: 0, filled: 0, stroked: 0 };
  if (fnArray.length > MAX_PDF_OPERATORS_PER_PAGE) {
    return {
      elements,
      counts,
      operatorCount: fnArray.length,
      truncated: true,
      warnings: ["PDF page operator limit exceeded; vector extraction stopped."]
    };
  }
  const names = new Map(Object.entries(ops).map(([name, value]) => [value, name]));
  const stateStack = [];
  let state = {
    matrix: [1, 0, 0, 1, 0, 0],
    strokeWidth: 1,
    strokeColor: [0, 0, 0],
    fillColor: [0, 0, 0],
    strokeAlpha: 1,
    fillAlpha: 1
  };
  let currentPath = [];
  let currentSubpath = null;
  let elementIndex = 0;
  let truncated = false;
  const addElement = element => {
    if (elements.length >= maxElements) {
      truncated = true;
      return;
    }
    elements.push(element);
  };
  const transformedRect = (matrix, rect) => {
    const [x, y, width, height] = rect.map(Number);
    if (![x, y, width, height].every(Number.isFinite)) return null;
    const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]
      .map(point => pdfMatrixPoint(matrix, point))
      .map(point => viewport.convertToViewportPoint(point[0], point[1]))
      .map(point => [
        Math.max(0, Math.min(1000, point[0] * 1000 / viewport.width)),
        Math.max(0, Math.min(1000, point[1] * 1000 / viewport.height))
      ]);
    return corners;
  };
  const startSubpath = point => {
    currentSubpath = { points: [], closed: false, hasCurves: false };
    currentPath.push(currentSubpath);
    currentSubpath.points.push(point);
  };
  const addPathPoint = point => {
    if (!currentSubpath) startSubpath(point);
    else if (currentSubpath.points.length < MAX_PDF_PATH_POINTS) currentSubpath.points.push(point);
    else truncated = true;
  };
  const readDrawOps = (data, operatorIndex) => {
    const decoded = pdfPathDrawData(data, state.matrix, viewport);
    for (const subpath of decoded.subpaths) {
      subpath.truncated = decoded.truncated && subpath.points.length >= MAX_PDF_PATH_POINTS;
      currentPath.push(subpath);
      if (subpath.hasCurves) counts.curves += 1;
      else counts.lines += Math.max(0, subpath.points.length - 1);
    }
    if (decoded.truncated) {
      truncated = true;
      warnings.push(`Page ${page}: path at operator ${operatorIndex} exceeded the point limit.`);
    }
  };
  const finalizePath = (operatorIndex, paintType, rule = "nonzero") => {
    if (!currentPath.length) return;
    if (["closeStroke", "closeFillStroke", "closeEOFillStroke"].includes(paintType) && currentSubpath?.points.length > 2) {
      currentSubpath.closed = true;
      const first = currentSubpath.points[0], last = currentSubpath.points.at(-1);
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6
        && currentSubpath.points.length < MAX_PDF_PATH_POINTS) currentSubpath.points.push(first);
    }
    const subpaths = currentPath;
    const sourceCommands = subpaths.flatMap(subpath => subpath.originalCommands || []);
    const sourcePoints = subpaths.flatMap(subpath =>
      (subpath.originalCommands || []).flatMap(command => command.point ? [command.point] : command.points || [])
    );
    const determinant = Math.abs(state.matrix[0] * state.matrix[3] - state.matrix[1] * state.matrix[2]);
    const element = {
      id: `pdf-${page}-vector-${++elementIndex}`,
      type: "pdf-path",
      page,
      coordinateSystem: "page-normalized-1000",
      source: {
        operatorIndex,
        sourceReference: null,
        coordinateSystem: "pdf-user-space",
        pageTransform: state.matrix.slice(),
        viewportTransform: viewport.transform.slice()
      },
      originalCommands: sourceCommands.slice(0, MAX_PDF_PATH_POINTS * 2),
      originalPointCount: sourcePoints.length,
      subpaths: subpaths.map(subpath => ({
        points: subpath.points,
        closed: subpath.closed,
        hasCurves: subpath.hasCurves,
        truncated: subpath.points.length >= MAX_PDF_PATH_POINTS && truncated,
        originalCommands: subpath.originalCommands || [],
        transformedCommands: subpath.transformedCommands || []
      })),
      paint: {
        operation: paintType,
        rule,
        stroke: ["stroke", "closeStroke", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke"].includes(paintType),
        fill: ["fill", "eoFill", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke", "rawFillPath"].includes(paintType),
        strokeWidth: state.strokeWidth,
        transformedStrokeWidth: state.strokeWidth * Math.sqrt(determinant),
        strokeColor: state.strokeColor,
        fillColor: state.fillColor,
        strokeAlpha: state.strokeAlpha,
        fillAlpha: state.fillAlpha
      },
      provenance: "pdfjs-operator-list"
    };
    if (element.paint.stroke) counts.stroked += 1;
    if (element.paint.fill) counts.filled += 1;
    counts.paths += 1;
    addElement(element);
    currentPath = [];
    currentSubpath = null;
  };
  const addImage = (operatorIndex, name, args) => {
    const points = transformedRect(state.matrix, [0, 0, 1, 1]);
    if (!points) return;
    counts.images += 1;
    addElement({
      id: `pdf-${page}-image-${counts.images}`,
      type: "pdf-image",
      page,
      coordinateSystem: "page-normalized-1000",
      bounds: points,
      source: {
        operatorIndex,
        sourceReference: typeof args?.[0] === "string" ? args[0].slice(0, 200) : null,
        operator: name,
        coordinateSystem: "pdf-image-unit-square",
        transform: state.matrix.slice()
      },
      provenance: "pdfjs-operator-list-image-paint"
    });
  };
  const paintNames = new Set([
    "stroke", "closeStroke", "fill", "eoFill", "fillStroke", "eoFillStroke",
    "closeFillStroke", "closeEOFillStroke", "rawFillPath"
  ]);
  for (let index = 0; index < fnArray.length; index += 1) {
    const name = names.get(fnArray[index]) || "unknown";
    const args = argsArray[index] || [];
    try {
      if (name === "save") {
        stateStack.push({ ...state, matrix: state.matrix.slice() });
      } else if (name === "restore" || name === "paintFormXObjectEnd") {
        if (stateStack.length) state = stateStack.pop();
      } else if (name === "transform" && args.length >= 6) {
        const matrix = args.slice(0, 6).map(Number);
        if (matrix.every(Number.isFinite)) state.matrix = pdfMatrixMultiply(state.matrix, matrix);
      } else if (name === "paintFormXObjectBegin") {
        stateStack.push({ ...state, matrix: state.matrix.slice() });
        const matrix = Array.isArray(args[0]) ? args[0].slice(0, 6).map(Number) : null;
        if (matrix?.length === 6 && matrix.every(Number.isFinite)) state.matrix = pdfMatrixMultiply(state.matrix, matrix);
        const bbox = Array.isArray(args[1]) && args[1].length === 4 ? args[1] : null;
        if (bbox) {
          const points = transformedRect(state.matrix, [bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]]);
          if (points) addElement({
            id: `pdf-${page}-form-clip-${index}`,
            type: "pdf-form-bounds",
            page,
            coordinateSystem: "page-normalized-1000",
            bounds: points,
            source: { operatorIndex: index, coordinateSystem: "pdf-user-space", transform: state.matrix.slice() },
            provenance: "pdfjs-form-xobject-bbox"
          });
        }
      } else if (name === "setLineWidth") {
        state.strokeWidth = Number(args[0]) || 0;
      } else if (name === "setStrokeRGBColor" || name === "setFillRGBColor") {
        const hexColor = typeof args[0] === "string" ? args[0].match(/^#?([0-9a-f]{6})$/i)?.[1] : null;
        const colorArgs = hexColor
          ? [0, 2, 4].map(offset => parseInt(hexColor.slice(offset, offset + 2), 16) / 255)
          : ArrayBuffer.isView(args[0]) || Array.isArray(args[0])
            ? Array.from(args[0]).slice(0, 3)
            : args.slice(0, 3);
        const color = colorArgs.map(Number);
        if (color.length === 3 && color.every(Number.isFinite)) state[name === "setStrokeRGBColor" ? "strokeColor" : "fillColor"] = color;
      } else if (name === "setStrokeGray" || name === "setFillGray") {
        const gray = Number(args[0]);
        if (Number.isFinite(gray)) state[name === "setStrokeGray" ? "strokeColor" : "fillColor"] = [gray, gray, gray];
      } else if (name === "setStrokeTransparent" || name === "setFillTransparent") {
        state[name === "setStrokeTransparent" ? "strokeAlpha" : "fillAlpha"] = 0;
      } else if (name === "setGState" && Array.isArray(args[0])) {
        for (const [key, value] of args[0]) {
          if (key === "LW" && Number.isFinite(Number(value))) state.strokeWidth = Number(value);
          if (key === "CA" && Number.isFinite(Number(value))) state.strokeAlpha = Number(value);
          if (key === "ca" && Number.isFinite(Number(value))) state.fillAlpha = Number(value);
        }
      } else if (name === "constructPath") {
        const paintName = names.get(Number(args[0])) || "unknown";
        const packedPaths = Array.isArray(args[1]) ? args[1] : [];
        const validPaths = packedPaths.filter(data => ArrayBuffer.isView(data) || Array.isArray(data));
        if (validPaths.length) {
          for (const data of validPaths) readDrawOps(data, index);
          if (paintNames.has(paintName)) finalizePath(index, paintName, paintName.startsWith("eo") || paintName === "closeEOFillStroke" ? "evenodd" : "nonzero");
          else warnings.push(`Page ${page}: unsupported PDF path paint operator at operator ${index}.`);
        } else warnings.push(`Page ${page}: unsupported PDF constructPath argument shape at operator ${index}.`);
      } else if (name === "moveTo" || name === "lineTo") {
        const original = args.slice(0, 2).map(Number);
        if (original.length === 2 && original.every(Number.isFinite)) {
          const transformed = pdfMatrixPoint(state.matrix, original);
          const converted = viewport.convertToViewportPoint(transformed[0], transformed[1]);
          const normalized = [
            Math.max(0, Math.min(1000, converted[0] * 1000 / viewport.width)),
            Math.max(0, Math.min(1000, converted[1] * 1000 / viewport.height))
          ];
          if (name === "moveTo") {
            currentSubpath = { points: [normalized], closed: false, hasCurves: false, originalCommands: [{ op: name, point: original }], transformedCommands: [{ op: name, point: transformed }] };
            currentPath.push(currentSubpath);
          } else if (currentSubpath) {
            currentSubpath.points.push(normalized);
            currentSubpath.originalCommands.push({ op: name, point: original });
            currentSubpath.transformedCommands.push({ op: name, point: transformed });
          }
        }
      } else if (name === "rectangle") {
        const [x, y, width, height] = args.slice(0, 4).map(Number);
        if ([x, y, width, height].every(Number.isFinite)) {
          const corners = [[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]]
            .map(point => pdfMatrixPoint(state.matrix, point));
          const subpath = {
            points: corners.map(point => {
              const converted = viewport.convertToViewportPoint(point[0], point[1]);
              return [converted[0] * 1000 / viewport.width, converted[1] * 1000 / viewport.height];
            }),
            closed: true,
            hasCurves: false,
            originalCommands: [{ op: "rectangle", rect: [x, y, width, height] }],
            transformedCommands: corners.map(point => ({ op: "point", point }))
          };
          currentPath.push(subpath);
          counts.rectangles += 1;
        }
      } else if (paintNames.has(name)) {
        finalizePath(index, name, name.startsWith("eo") || name === "closeEOFillStroke" ? "evenodd" : "nonzero");
      } else if (name === "clip" || name === "eoClip") {
        if (currentPath.length) {
          counts.clips += 1;
          addElement({
            id: `pdf-${page}-clip-${counts.clips}`,
            type: "pdf-clipping-path",
            page,
            coordinateSystem: "page-normalized-1000",
            rule: name === "eoClip" ? "evenodd" : "nonzero",
            subpaths: currentPath.map(subpath => ({ points: subpath.points, closed: subpath.closed })),
            source: { operatorIndex: index, coordinateSystem: "pdf-user-space", transform: state.matrix.slice() },
            provenance: "pdfjs-operator-list-clipping"
          });
        }
      } else if (name === "endPath") {
        currentPath = [];
        currentSubpath = null;
      } else if (name === "paintImageXObject" || name === "paintInlineImageXObject"
        || name === "paintImageMaskXObject" || name === "paintInlineImageXObjectGroup"
        || name === "paintImageMaskXObjectGroup" || name === "paintImageXObjectRepeat"
        || name === "paintImageMaskXObjectRepeat") {
        addImage(index, name, args);
      }
    } catch (error) {
      warnings.push(`Page ${page}: vector operator ${index} (${name}) was skipped: ${error.message}`);
    }
    if (truncated) break;
  }
  if (truncated) warnings.push(`Page ${page}: vector extraction reached its configured element or point limit.`);
  const boundary = reconstructPdfBoundaryCandidates(elements, labels, page);
  return {
    elements,
    counts,
    operatorCount: fnArray.length,
    truncated,
    warnings: [...new Set(warnings)].slice(0, 100),
    boundaryCandidates: boundary.candidates,
    wallNetworkDiagnostics: {
      ...boundary.diagnostics,
      vectorOperatorCount: fnArray.length
    }
  };
}

function renderEntitiesToPng(entities = [], title = "CAD drawing") {
  const points = [];
  for (const entity of entities || []) points.push(...cadEntityPoints(entity, true));
  if (!points.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX) || maxX === minX && maxY === minY) return null;
  const canvas = createCanvas(2048, 2048);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const rangeX = maxX - minX || 1;
  const rangeY = maxY - minY || 1;
  const scale = Math.min(1920 / rangeX, 1920 / rangeY);
  const offsetX = (2048 - rangeX * scale) / 2;
  const offsetY = (2048 - rangeY * scale) / 2;
  const tx = ([x, y]) => [offsetX + (x - minX) * scale, offsetY + (maxY - y) * scale];
  ctx.strokeStyle = "#20252b";
  ctx.fillStyle = "#20252b";
  ctx.lineWidth = 1.5;

  for (const entity of entities || []) {
    const type = String(entity?.type || "").toUpperCase();
    try {
      if (type === "LINE") {
        const [start, end] = linePoints(entity);
        if (!start || !end) continue;
        const a = tx(start); const b = tx(end);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      } else if (["POLYLINE", "LWPOLYLINE"].includes(type)) {
        const vertices = cadPolylinePoints(entity);
        if (vertices.length) {
          ctx.beginPath();
          vertices.forEach((vertex, index) => {
            const p = tx(vertex);
            if (index === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
          });
          if (entity.flag === 1 || entity.closed) ctx.closePath();
          ctx.stroke();
        }
      } else if (type === "CIRCLE") {
        const center = tx(pointTuple(entity.centerPoint || entity.center));
        const radius = Number(entity.radius) * scale;
        if (center && Number.isFinite(radius) && radius > 0) { ctx.beginPath(); ctx.arc(center[0], center[1], radius, 0, Math.PI * 2); ctx.stroke(); }
      } else if (type === "ARC") {
        const center = tx(pointTuple(entity.centerPoint || entity.center));
        const radius = Number(entity.radius) * scale;
        if (center && Number.isFinite(radius)) {
          ctx.beginPath(); ctx.arc(center[0], center[1], radius, -(Number(entity.endAngle) || 0), -(Number(entity.startAngle) || 0), false); ctx.stroke();
        }
      } else if (/TEXT|MTEXT/.test(type)) {
        const text = entityText(entity).join(" ");
        const point = tx(pointTuple(entity.startPoint || entity.insertionPoint || entity.position));
        if (text && point) {
          ctx.font = `${Math.max(10, Math.min(32, (Number(entity.textHeight) * scale) || 14))}px sans-serif`;
          ctx.fillText(text, point[0], point[1]);
        }
      }
    } catch {}
  }
  ctx.fillStyle = "#667085";
  ctx.font = "18px sans-serif";
  ctx.fillText(title, 24, 36);
  return canvas.toBuffer("image/jpeg", 90);
}

async function renderPdf(buffer, { maxPages = 50, onPage, renderPage } = {}) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, disableWorker: true });
  const pdf = await loadingTask.promise;
  try {
  if (pdf.numPages > maxPages) {
    throw Object.assign(new Error(`This PDF has ${pdf.numPages} pages. The current processing limit is ${maxPages} pages per file.`), { status: 413, code: "pdf_page_limit" });
  }
  const pageImages = [];
  const textPages = [];
  const annotations = [];
  const pages = [];
  const documentVectorCounts = { paths: 0, lines: 0, curves: 0, rectangles: 0, clips: 0, images: 0, filled: 0, stroked: 0 };
  let documentVectorElementCount = 0;
  let documentVectorTruncated = false;
  const imagePaintOps = new Set([
    "paintImageMaskXObject",
    "paintImageMaskXObjectGroup",
    "paintImageXObject",
    "paintInlineImageXObject",
    "paintInlineImageXObjectGroup",
    "paintImageXObjectRepeat",
    "paintImageMaskXObjectRepeat"
  ].map(name => pdfjs.OPS?.[name]).filter(Number.isInteger));
  const renderPageFn = typeof renderPage === "function"
    ? renderPage
    : (page, context, viewport) => page.render({ canvasContext: context, viewport }).promise;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    let page = null;
    let pageBuffer = null;
    let pageData = null;
    try {
    page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 2048 / Math.max(viewport.width, viewport.height));
    const outputViewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(outputViewport.width), Math.ceil(outputViewport.height));
    const context = canvas.getContext("2d");
    await renderPageFn(page, context, outputViewport, pageNumber);
    const pageImage = canvas.toBuffer("image/jpeg", 86);
    pageBuffer = pageImage;
    if (pageNumber <= 6) pageImages.push({
      page: pageNumber,
      buffer: pageImage,
      width: canvas.width,
      height: canvas.height
    });
    const textContent = await page.getTextContent();
    const textItems = (textContent.items || []).filter(item => typeof item.str === "string" && item.str.trim());
    const text = textItems.map(item => cleanText(item.str, 1000)).filter(Boolean).join(" ");
    let ocrText = "";
    let textRegions = textItems.slice(0, 1000).map(item => {
      const position = outputViewport.convertToViewportPoint(item.transform?.[4] || 0, item.transform?.[5] || 0);
      const width = Math.max(0, Number(item.width) * scale || 0);
      const height = Math.max(0, Number(item.height) * scale || 0);
      return {
        text: cleanText(item.str, 500),
        bounds: {
          left: Math.max(0, position[0]),
          top: Math.max(0, position[1] - height),
          right: Math.max(0, position[0] + width),
          bottom: Math.max(0, position[1])
        },
        coordinateSpace: "rendered-page-pixels"
      };
    });
    if (textItems.length < 24) {
      try {
        const ocr = await recognizeImage(pageImage, {
          page: pageNumber,
          coordinateSpace: "rendered-page-pixels",
          timeoutMs: 45000
        });
        const ocrRegions = (ocr.languageResults || []).flatMap(result =>
          (result.words || []).map(word => ({
            text: word.text,
            bounds: word.bounds,
            coordinateSpace: "rendered-page-pixels",
            ocr: true,
            ocrConfidence: word.confidence
          }))
        );
        const uniqueOcrRegions = [];
        for (const region of ocrRegions) {
          const duplicate = uniqueOcrRegions.find(existing =>
            existing.text.toLowerCase() === region.text.toLowerCase()
            && Math.abs(existing.bounds.left - region.bounds.left) < 12
            && Math.abs(existing.bounds.top - region.bounds.top) < 12);
          if (!duplicate) uniqueOcrRegions.push(region);
        }
        if (uniqueOcrRegions.length) {
          textRegions = [...textRegions, ...uniqueOcrRegions].slice(0, 1000);
          ocrText = String(ocr.text || "").slice(0, 12000);
        }
      } catch (ocrError) {
        // OCR is evidence only. Keep the original preview and geometry result when OCR is unavailable.
      } finally {
        await terminateOcrWorker();
      }
    }
    const labelEntities = textRegions.map(region => ({
      page: pageNumber,
      text: region.text,
      position: {
        x: ((region.bounds.left + region.bounds.right) / 2) * 1000 / outputViewport.width,
        y: ((region.bounds.top + region.bounds.bottom) / 2) * 1000 / outputViewport.height
      }
    }));
    const operatorList = await page.getOperatorList();
    const imageOperatorCount = operatorList.fnArray.filter(operation => imagePaintOps.has(operation)).length;
    const remainingVectorElements = Math.max(0, MAX_PDF_VECTOR_ELEMENTS - documentVectorElementCount);
    const vectorGeometry = extractPdfVectorGeometry(
      operatorList,
      pdfjs.OPS,
      outputViewport,
      pageNumber,
      Math.min(MAX_PDF_VECTOR_ELEMENTS_PER_PAGE, remainingVectorElements),
      labelEntities
    );
    documentVectorElementCount += vectorGeometry.elements.length;
    documentVectorTruncated ||= vectorGeometry.truncated || documentVectorElementCount >= MAX_PDF_VECTOR_ELEMENTS;
    for (const [key, count] of Object.entries(vectorGeometry.counts)) {
      documentVectorCounts[key] = (documentVectorCounts[key] || 0) + count;
    }
    const nativeTextCharacters = text.replace(/\s+/g, "").length;
    const contentKind = imageOperatorCount && nativeTextCharacters < 24
      ? "image-only-or-scanned"
      : imageOperatorCount
        ? "mixed-image-text"
        : nativeTextCharacters
          ? "native-text"
          : "vector-or-blank";
    const pageAnnotations = await page.getAnnotations();
    const pageAnnotationRecords = [];
    for (const annotation of pageAnnotations || []) {
      const record = {
        page: pageNumber,
        type: annotation.subtype || annotation.type || "annotation",
        text: cleanText(annotation.contents || annotation.title || annotation.richText?.toString?.() || "", 2000)
      };
      annotations.push(record);
      pageAnnotationRecords.push(record);
    }
    pageData = {
      page: pageNumber,
      text: [text, ocrText].filter(Boolean).join("\n").slice(0, 12000),
      nativeText: text,
      ocrText: ocrText,
      textRegions,
      pageSizePoints: { width: viewport.width, height: viewport.height },
      pageRotation: page.rotate,
      contentType: text ? "native-text-and-page-render" : "page-render-without-native-text",
      contentKind,
      imageOperatorCount,
      nativeTextCharacters,
      vectorGeometry: vectorGeometry.elements,
      vectorGeometrySummary: {
        operatorCount: vectorGeometry.operatorCount,
        elementCount: vectorGeometry.elements.length,
        counts: vectorGeometry.counts,
        truncated: vectorGeometry.truncated,
        warnings: vectorGeometry.warnings,
        wallNetworkDiagnostics: vectorGeometry.wallNetworkDiagnostics
      },
      boundaryCandidates: vectorGeometry.boundaryCandidates,
      imageSize: { width: canvas.width, height: canvas.height },
      annotations: pageAnnotationRecords,
      measurementsFound: [...new Set(measureRegexText(text))],
      textAvailable: Boolean(text.trim())
    }
    } catch (error) {
      pageData = {
        page: pageNumber,
        extractionStatus: "failed",
        processingError: String(error?.message || "This page could not be processed.").slice(0, 500),
        text: "",
        nativeText: "",
        textRegions: [],
        annotations: [],
        measurementsFound: [],
        textAvailable: false
      };
    } finally {
      page?.cleanup?.();
    }
    pages.push(pageData);
    textPages.push({ page: pageNumber, text: pageData.text || "", textRegions: pageData.textRegions || [] });
    if (typeof onPage === "function") {
      await onPage({ ...pageData, pageCount: pdf.numPages, buffer: pageBuffer });
    }
  }
  const metadata = await pdf.getMetadata().catch(() => null);
  let combined = pageImages[0]?.buffer || null;
  let previewSize = pageImages[0]
    ? { width: pageImages[0].width, height: pageImages[0].height }
    : null;
  if (pageImages.length > 1) {
    const images = await Promise.all(pageImages.map(item => loadImage(item.buffer)));
    const width = 2048;
    const tileHeight = 1152;
    const canvas = createCanvas(width, tileHeight * images.length);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index];
      const scale = Math.min((width - 40) / image.width, (tileHeight - 40) / image.height);
      const drawWidth = image.width * scale;
      const drawHeight = image.height * scale;
      const left = (width - drawWidth) / 2;
      const top = index * tileHeight + (tileHeight - drawHeight) / 2;
      ctx.drawImage(image, left, top, drawWidth, drawHeight);
      const page = pages.find(item => item.page === pageImages[index].page);
      if (page) {
        page.previewPlacement = {
          left,
          top,
          width: drawWidth,
          height: drawHeight,
          scale,
          coordinateSpace: "combined-preview-pixels"
        };
      }
    }
    combined = canvas.toBuffer("image/jpeg", 92);
    previewSize = { width: canvas.width, height: canvas.height };
  } else if (pageImages.length === 1) {
    const page = pages.find(item => item.page === pageImages[0].page);
    if (page) {
      page.previewPlacement = {
        left: 0,
        top: 0,
        width: pageImages[0].width,
        height: pageImages[0].height,
        scale: 1,
        coordinateSpace: "combined-preview-pixels"
      };
    }
  }
  const textCombined = textPages.map(page => `PAGE ${page.page}\n${page.text}`).join("\n\n");
  const boundaryCandidates = pages.flatMap(page =>
    deduplicateBoundaryCandidates(page.boundaryCandidates || [])
  ).slice(0, 500);
  const hasVectorEvidence = documentVectorCounts.paths > 0 || documentVectorCounts.lines > 0 || documentVectorCounts.rectangles > 0;
  const hasRasterEvidence = documentVectorCounts.images > 0;
  const sourceType = hasVectorEvidence && hasRasterEvidence
    ? "hybrid"
    : hasVectorEvidence
      ? "vector"
      : "raster";
  const result = {
    buffer: combined,
    mimeType: combined ? "image/jpeg" : null,
    format: "PDF",
    sourceType,
    sourceDetection: {
      type: sourceType,
      vectorEvidence: hasVectorEvidence,
      rasterEvidence: hasRasterEvidence,
      imageOperatorCount: documentVectorCounts.images,
      vectorElementCount: documentVectorElementCount
    },
    pageCount: pdf.numPages,
    previewSize,
    vectorGeometryExtracted: documentVectorCounts.paths > 0 || documentVectorCounts.images > 0,
    vectorGeometrySummary: {
      elementCount: documentVectorElementCount,
      counts: documentVectorCounts,
      truncated: documentVectorTruncated,
      warnings: pages.flatMap(item => item.vectorGeometrySummary?.warnings || []).slice(0, 100)
    },
    boundaryCandidates,
    roomBoundaryDiagnostics: {
      pageCount: pdf.numPages,
      pages: pages.map(page => ({
        page: page.page,
        coordinateSpace: "page-normalized-1000",
        pageRotation: page.pageRotation || 0,
        pageSizePoints: page.pageSizePoints || null,
        imageSize: page.imageSize || null,
        ...page.vectorGeometrySummary?.wallNetworkDiagnostics
      }))
    },
    text: cleanText(textCombined, 12000),
    textPages,
    pages,
    annotations,
    metadata: metadata?.info ? {
      title: metadata.info.Title || null,
      author: metadata.info.Author || null,
      subject: metadata.info.Subject || null,
      creator: metadata.info.Creator || null,
      producer: metadata.info.Producer || null
    } : null,
    measurementsFound: [...new Set(measureRegexText(textCombined))].slice(0, 500)
  };
  return result;
  } finally {
    await loadingTask.destroy();
  }
}

function multiplyCadMatrices(left, right) {
  const [a, b, c, d, e, f] = left;
  const [g, h, i, j, k, l] = right;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f
  ];
}

function transformCadPoint(matrix, point) {
  const x = Number(point?.x), y = Number(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { ...point, x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] };
}

function insertCadMatrix(insert, block, column = 0, row = 0) {
  const x = Number(insert.position?.x || 0), y = Number(insert.position?.y || 0);
  const scaleX = Number.isFinite(Number(insert.xScale)) ? Number(insert.xScale) : 1;
  const scaleY = Number.isFinite(Number(insert.yScale)) ? Number(insert.yScale) : 1;
  const angle = Number(insert.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const a = cos * scaleX, b = sin * scaleX, c = -sin * scaleY, d = cos * scaleY;
  const baseX = Number(block?.position?.x || 0), baseY = Number(block?.position?.y || 0);
  const columnOffset = Number(insert.columnSpacing || 0) * column;
  const rowOffset = Number(insert.rowSpacing || 0) * row;
  return [
    a, b, c, d,
    x + a * columnOffset + c * rowOffset - a * baseX - c * baseY,
    y + b * columnOffset + d * rowOffset - b * baseX - d * baseY
  ];
}

function expandDxfBlockInserts(entities, blocks, limits = {}) {
  const maxEntities = Number(limits.maxEntities) || 5000;
  const maxDepth = Number(limits.maxDepth) || 8;
  const maxInstances = Number(limits.maxInstances) || 2000;
  const blockMap = new Map(Object.entries(blocks || {}));
  const expanded = [];
  const warnings = [];
  const unsupportedTypes = {};
  let instanceCount = 0;
  let expandedRootInsertCount = 0;
  const rootMatrix = [1, 0, 0, 1, 0, 0];
  const walk = (insert, parentMatrix, chain, ancestors, inheritedLayer, depth, arrayTag = "0,0") => {
    const name = cleanText(insert.name || insert.block || "", 120);
    const block = blockMap.get(name);
    if (!block) {
      warnings.push(`INSERT ${insert.handle || "unknown"} references missing block ${name || "(unnamed)"}.`);
      return;
    }
    if (depth >= maxDepth || ancestors.has(name)) {
      warnings.push(`Nested block expansion stopped at depth/cycle for block ${name}.`);
      return;
    }
    const position = insert.position || {};
    const zScale = Number.isFinite(Number(insert.zScale)) ? Number(insert.zScale) : 1;
    if (Math.abs(Number(position.z) || 0) > 1e-8
      || Math.abs(Number(block.position?.z) || 0) > 1e-8
      || Math.abs(zScale - 1) > 1e-8) {
      warnings.push(`INSERT ${insert.handle || "unknown"} uses unsupported non-planar Z placement or scale.`);
      return;
    }
    const columns = Math.max(1, Math.min(100, Math.floor(Number(insert.columnCount) || 1)));
    const rows = Math.max(1, Math.min(100, Math.floor(Number(insert.rowCount) || 1)));
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(name);
    const nextChain = [...chain, String(insert.handle || `insert-${depth + 1}`)].slice(-8);
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        if (instanceCount >= maxInstances) {
          warnings.push(`Block expansion reached the ${maxInstances}-instance safety limit.`);
          return;
        }
        instanceCount += 1;
        const arrayMatrix = multiplyCadMatrices(parentMatrix, insertCadMatrix(insert, block, column, row));
        const instanceTag = `${arrayTag}:${column},${row}`;
        for (const [index, entity] of (block.entities || []).entries()) {
          const type = String(entity.type || "").toUpperCase();
          if (type === "INSERT") {
            walk(entity, arrayMatrix, nextChain, nextAncestors, insert.layer || inheritedLayer, depth + 1, `${instanceTag}:${index}`);
            continue;
          }
          const nonPlanar = Math.abs(Number(entity.elevation) || 0) > 1e-8
            || (entity.vertices || []).some(vertex => Math.abs(Number(vertex.z) || 0) > 1e-8)
            || (entity.extrusionDirection && (
              Math.abs(Number(entity.extrusionDirection.x) || 0) > 1e-8
              || Math.abs(Number(entity.extrusionDirection.y) || 0) > 1e-8
              || (Number.isFinite(Number(entity.extrusionDirection.z))
                && Math.abs(Number(entity.extrusionDirection.z) - 1) > 1e-8)
            ));
          if (!["LINE", "POLYLINE", "LWPOLYLINE"].includes(type)
            || nonPlanar
            || (entity.vertices || []).some(vertex => Math.abs(Number(vertex.bulge || 0)) > 1e-12)) {
            unsupportedTypes[type || "UNKNOWN"] = (unsupportedTypes[type || "UNKNOWN"] || 0) + 1;
            continue;
          }
          if (expanded.length >= maxEntities) {
            warnings.push(`Block expansion reached the ${maxEntities}-entity safety limit.`);
            return;
          }
          const transformed = {
            ...entity,
            handle: `${nextChain.join("-")}-${entity.handle || index}-${instanceTag}`.slice(0, 80),
            originalHandle: entity.handle || null,
            layer: !entity.layer || entity.layer === "0" ? (insert.layer || inheritedLayer || "0") : entity.layer,
            coordinateSpace: "insert-transformed-model-space-drawing-units",
            insertChain: nextChain,
            transformMatrix: arrayMatrix
          };
          if (Array.isArray(entity.vertices)) {
            transformed.vertices = entity.vertices.map(vertex => transformCadPoint(arrayMatrix, vertex)).filter(Boolean);
          }
          expanded.push(transformed);
        }
      }
    }
  };
  for (const entity of entities || []) {
    if (String(entity.type || "").toUpperCase() !== "INSERT" || entity.inPaperSpace) continue;
    const expandedBefore = expanded.length;
    walk(entity, rootMatrix, [], new Set(), entity.layer || null, 0);
    if (expanded.length > expandedBefore) expandedRootInsertCount += 1;
  }
  if (Object.keys(unsupportedTypes).length) warnings.push("Some block-local curved or unsupported entity types were retained locally and not transformed.");
  return {
    entities: expanded,
    warnings: [...new Set(warnings)].slice(0, 100),
    unsupportedTypes,
    instanceCount,
    expandedRootInsertCount
  };
}

async function renderDxf(buffer) {
  const DxfParserModule = require("dxf-parser");
  const DxfParser = DxfParserModule.DxfParser
    || DxfParserModule.default?.DxfParser
    || (typeof DxfParserModule === "function" ? DxfParserModule : DxfParserModule.default);
  const parser = new DxfParser();
  const dxf = parser.parseSync(buffer.toString("utf8"));
  const entities = dxf.entities || [];
  if (entities.length > 5000) {
    throw Object.assign(new Error("This DXF contains too many entities for safe document processing."), { status: 413, code: "cad_entity_limit" });
  }
  const summary = summarizeEntities(entities);
  const modelSummary = summarizeEntities(entities.filter(entity => !entity.inPaperSpace));
  const blocks = Object.entries(dxf.blocks || {});
  const blockEntityEntries = blocks.flatMap(([blockName, block]) =>
    (Array.isArray(block.entities) ? block.entities : []).map((entity, index) => ({ blockName, entity, index }))
  );
  const header = dxf.header || {};
  const insunits = header.$INSUNITS ?? header.insUnits ?? null;
  const unitNames = { 1: "inches", 2: "feet", 3: "miles", 4: "mm", 5: "cm", 6: "m", 7: "km", 8: "microinches", 9: "mils", 10: "yards" };
  const modelEntities = entities.filter(entity => !entity.inPaperSpace);
  const paperSpaceEntities = entities.filter(entity => Boolean(entity.inPaperSpace));
  const blockExpansion = expandDxfBlockInserts(modelEntities, dxf.blocks);
  const expandedBlockEntities = blockExpansion.entities;
  const planEntities = [...modelEntities, ...expandedBlockEntities];
  const normalizedEntities = entities.map(cadEntityRecord);
  const normalizedModelEntities = modelEntities.map(cadEntityRecord);
  const normalizedBlockEntities = blockEntityEntries.slice(0, 1000).map(({ blockName, entity, index }) =>
    cadEntityRecord(entity, index, { blockName })
  );
  const expandedBlockEntityRecords = expandedBlockEntities.slice(0, 2000).map((entity, index) =>
    cadEntityRecord(entity, index, { coordinateSpace: "insert-transformed-model-space-drawing-units" })
  );
  const previewSupportedTypes = new Set(["LINE", "POLYLINE", "LWPOLYLINE", "CIRCLE", "ARC", "TEXT", "MTEXT"]);
  const unsupportedPreviewEntities = entities.filter(entity => {
    const type = String(entity?.type || "").toUpperCase();
    const curvedPolyline = ["POLYLINE", "LWPOLYLINE"].includes(type)
      && (entity.vertices || []).some(vertex => Number(vertex.bulge || 0) !== 0);
    return !previewSupportedTypes.has(type) || curvedPolyline;
  });
  const unsupportedPreviewEntityCounts = summarizeEntities(unsupportedPreviewEntities).entityCounts;
  const excludedArchitecturalLayer = /dimension|dim-|annotation|text|door|window|furniture|hatch|center|axis|measure|guide/i;
  const recognizedWallLayer = /(^|[-_ .])(wall|walls|partition|partitions|a-wall|s-wall|mur|murs|حائط|حوائط|جدار|جدران)([-_ .]|$)/i;
  const openWallEvidenceCount = planEntities.filter(entity => {
    const type = String(entity?.type || "").toUpperCase();
    const layer = String(entity?.layer || "");
    if (excludedArchitecturalLayer.test(layer) || !recognizedWallLayer.test(layer)) return false;
    if (type === "LINE") return true;
    return ["POLYLINE", "LWPOLYLINE"].includes(type)
      && !entity.closed && !entity.shape && !(Number(entity.flag || 0) & 1);
  }).length;
  const unclassifiedOpenEntityCount = planEntities.filter(entity => {
    const type = String(entity?.type || "").toUpperCase();
    const layer = String(entity?.layer || "");
    return !excludedArchitecturalLayer.test(layer) && !recognizedWallLayer.test(layer)
      && (type === "LINE" || (["POLYLINE", "LWPOLYLINE"].includes(type)
        && !entity.closed && !entity.shape && !(Number(entity.flag || 0) & 1)));
  }).length;
  const curvedPolylineCount = planEntities.filter(entity =>
    ["POLYLINE", "LWPOLYLINE"].includes(String(entity?.type || "").toUpperCase())
    && (entity.vertices || []).some(vertex => Number(vertex.bulge || 0) !== 0)
  ).length;
  const blockEntityTypes = new Set(blockEntityEntries.map(({ entity }) => String(entity?.type || "UNKNOWN").toUpperCase()));
  const blockDefinitions = blocks.slice(0, 250).map(([name, block]) => ({
    name: cleanText(block.name || name, 120),
    handle: cleanText(block.handle || "", 80) || null,
    position: pointRecord(block.position),
    paperSpace: Boolean(block.paperSpace),
    xrefPath: cleanText(block.xrefPath || "", 500) || null,
    entityCount: Array.isArray(block.entities) ? block.entities.length : 0,
    entityTypes: [...new Set((block.entities || []).map(entity => String(entity?.type || "UNKNOWN").toUpperCase()))].sort()
  }));
  const insertReferences = normalizedEntities
    .filter(entity => entity.source.type === "INSERT")
    .map(entity => ({
      handle: entity.source.handle,
      blockName: entity.blockName,
      position: entity.position,
      position3d: entity.position3d,
      xScale: entity.xScale,
      yScale: entity.yScale,
      zScale: entity.zScale,
      rotation: entity.rotation,
      columnCount: entity.columnCount,
      rowCount: entity.rowCount,
      columnSpacing: entity.columnSpacing,
      rowSpacing: entity.rowSpacing
    }));
  const wallNetworkDiagnostics = {};
  const wallNetworkCandidates = polygonizeWallSegments(planEntities, 100, wallNetworkDiagnostics);
  const wallThicknessCandidates = inferWallThicknessCandidates(planEntities);
  const layoutCounts = {
    modelSpaceEntityCount: modelEntities.length,
    paperSpaceEntityCount: paperSpaceEntities.length,
    layoutNamesAvailable: entities.some(entity => entity.layout || entity.layoutName)
  };
  return {
    buffer: renderEntitiesToPng(planEntities, "DXF model-space drawing"),
    mimeType: "image/jpeg",
    format: "DXF",
    pageCount: 1,
    text: cleanText([...summary.texts, ...summary.annotations.map(item => item.text)].join("\n"), 12000),
    ...summary,
    normalizedEntitiesTruncated: normalizedEntities.length > 1000,
    entityRecordCount: normalizedEntities.length,
    normalizedEntities: normalizedEntities.slice(0, 1000),
    normalizedModelEntities,
    modelEntityRecordCount: normalizedModelEntities.length,
    normalizedModelEntitiesTruncated: normalizedModelEntities.length > 1000,
    modelDimensions: modelSummary.dimensions,
    blockDefinitions,
    blockDefinitionsCount: blocks.length,
    blockDefinitionsTruncated: blocks.length > blockDefinitions.length,
    blockEntityRecordCount: blockEntityEntries.length,
    blockEntitiesTruncated: blockEntityEntries.length > normalizedBlockEntities.length,
    normalizedBlockEntities,
    expandedBlockEntityRecords,
    expandedBlockEntityCount: expandedBlockEntities.length,
    expandedBlockEntitiesTruncated: blockExpansion.entities.length > expandedBlockEntityRecords.length,
    paperSpaceEntities: paperSpaceEntities.slice(0, 1000).map(cadEntityRecord),
    paperSpaceEntitiesTruncated: paperSpaceEntities.length > 1000,
    insertReferences,
    entityCoverage: {
      modelAndPaperEntityCount: entities.length,
      ...layoutCounts,
      layoutProcessing: "Model-space geometry is analyzed separately; dxf-parser does not expose named layout identities, so paper-space entities are preserved but not combined or independently segmented.",
      blockEntityCount: blockEntityEntries.length,
      expandedInsertEntityCount: expandedBlockEntities.length,
      expandedInsertInstanceCount: blockExpansion.instanceCount,
      unsupportedBlockExpansionEntityCounts: blockExpansion.unsupportedTypes,
      blockExpansionWarnings: blockExpansion.warnings,
      unsupportedPreviewEntityCounts,
      openWallEvidenceCount,
      unclassifiedOpenEntityCount,
      wallNetworkDiagnostics,
      wallThicknessCandidates,
      blockEntityTypes: [...blockEntityTypes].sort(),
      externalReferenceCount: blocks.filter(([, block]) => Boolean(block.xrefPath)).length,
      unexpandedInsertCount: Math.max(0,
        modelEntities.filter(entity => String(entity.type || "").toUpperCase() === "INSERT").length
          - blockExpansion.expandedRootInsertCount),
      curvedPolylineCount,
      limitations: [
        ...(Object.keys(unsupportedPreviewEntityCounts).length
          ? ["The preview omits some entity types; the original DXF and normalized entity data remain available."]
          : []),
        ...(blockEntityEntries.length
          ? ["Supported LINE and straight POLYLINE block geometry is transformed through bounded nested INSERT matrices for model-space review. Curved/unsupported block entities remain block-local."]
          : []),
        ...(paperSpaceEntities.length
          ? ["Paper-space entities are preserved separately and excluded from floor-plan room proposals; named layout identity is not available from the parser."]
          : []),
        "Wall-network polygons are low-confidence candidates. Geometry from unclassified layers is not asserted to be a wall, and openings are not automatically closed.",
        ...(curvedPolylineCount
          ? ["Curved polyline segments are tessellated only for review; they are excluded from room-boundary suggestions and remain unverified."]
          : []),
        ...(blocks.some(([, block]) => block.xrefPath)
          ? ["External references are listed by path but their external drawing contents are not embedded or resolved."]
          : [])
      ]
    },
    extents: cadExtents(planEntities),
    boundaryCandidates: [
      ...closedBoundaryCandidates(planEntities),
      ...wallNetworkCandidates
    ].filter(candidate => !candidate.curved).slice(0, 100),
    metadata: {
      unitsCode: insunits,
      units: insunits != null ? unitNames[Number(insunits)] || "drawing units" : "unspecified",
      measurement: header.$MEASUREMENT ?? null,
      scale: header.$DIMLFAC ?? null
    }
  };
}

async function renderDwg(buffer) {
  const { parseLibreDwgFile } = await import("@mlightcad/libredwg-converter/node");
  const parsed = await parseLibreDwgFile(buffer);
  const database = parsed.database;
  const entities = database?.entities || [];
  const summary = summarizeEntities(entities);
  let renderBuffer = null;
  if (database?.thumbnailImage?.length) {
    try {
      const image = await loadImage(Buffer.from(database.thumbnailImage));
      const canvas = createCanvas(2048, 2048);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 2048, 2048);
      const scale = Math.min(1920 / image.width, 1920 / image.height);
      const width = image.width * scale;
      const height = image.height * scale;
      ctx.drawImage(image, (2048 - width) / 2, (2048 - height) / 2, width, height);
      renderBuffer = canvas.toBuffer("image/jpeg", 92);
    } catch {}
  }
  if (!renderBuffer) renderBuffer = renderEntitiesToPng(entities, "DWG drawing");
  const header = database?.header || {};
  return {
    buffer: renderBuffer,
    mimeType: renderBuffer ? "image/jpeg" : null,
    format: "DWG",
    pageCount: 1,
    text: cleanText([...summary.texts, ...summary.annotations.map(item => item.text)].join("\n"), 12000),
    ...summary,
    parserStats: parsed.stats,
    metadata: {
      unitsCode: header?.insUnits ?? header?.INSUNITS ?? null,
      scale: header?.dimlfac ?? header?.DIMLFAC ?? null,
      measurement: header?.measurement ?? header?.MEASUREMENT ?? null,
      thumbnailAvailable: Boolean(database?.thumbnailImage?.length)
    }
  };
}

async function processDocument(buffer, mimeType, filename = "", options = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error("The uploaded drawing or document is empty."), { status: 400 });
  const lowerName = String(filename || "").toLowerCase();
  const lowerMime = String(mimeType || "").toLowerCase();
  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf") || buffer.subarray(0, 5).toString("ascii").toUpperCase() === "%PDF-") return renderPdf(buffer, options);
  if (lowerName.endsWith(".dxf") || lowerMime === "image/vnd.dxf" || lowerMime === "application/dxf") return renderDxf(buffer);
  if (lowerName.endsWith(".dwg") || lowerMime === "image/vnd.dwg" || lowerMime === "application/acad" || lowerMime === "application/x-dwg"
    || /^AC(?:1[0-9]{3}|2[0-9]{3})/.test(buffer.subarray(0, 6).toString("ascii"))) {
    throw Object.assign(new Error("DWG parsing is paused pending licensing and isolation review of the installed GPL-3.0 converter. Export the drawing to DXF for current processing."), {
      status: 415,
      code: "dwg_converter_review_required"
    });
  }
  throw Object.assign(new Error("Unsupported drawing or document format."), { status: 415 });
}

module.exports = {
  processDocument,
  summarizeEntities,
  renderEntitiesToPng,
  cadEntityRecord,
  cadExtents,
  closedBoundaryCandidates,
  polygonizeWallSegments,
  inferWallThicknessCandidates,
  reconstructPdfBoundaryCandidates
};
