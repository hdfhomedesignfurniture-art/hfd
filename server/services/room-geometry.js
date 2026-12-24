"use strict";

const ROOM_LABELS = [
  ["reception", /\b(reception|receiving|reception\s*area)\b|استقبال|ريسبشن/i, "Reception"],
  ["open-plan-living", /\b(open[\s-]*plan|open\s*living|living[\s/&+]*dining|kitchen[\s/&+]*dining)\b|معيشة\s*وسفرة|صالة\s*وسفرة|مطبخ\s*وسفرة/i, "Open-plan Living"],
  ["living-room", /\b(living\s*room|lounge|sitting\s*room)\b|غرفة\s*المعيشة|معيشة|صالة/i, "Living Room"],
  ["master-bedroom", /\b(master\s*(bed(room)?|suite)|primary\s*bed(room)?)\b|غرفة\s*النوم\s*الرئيسية|ماستر/i, "Master Bedroom"],
  ["kids-room", /\b(kids?|children'?s?)\s*bed(room)?\b|غرفة\s*أطفال|أطفال/i, "Kids Room"],
  ["bedroom", /\b(bed\s*room|bedroom)\b|غرفة\s*نوم|نوم/i, "Bedroom"],
  ["guest-bathroom", /\b(guest\s*(bath(room)?|toilet|wc)|powder\s*room)\b|حمام\s*ضيوف|دورة\s*مياه\s*للضيوف/i, "Guest Bathroom"],
  ["bathroom", /\b(bath\s*room|bathroom|toilet|wc)\b|حمام|دورة\s*مياه/i, "Bathroom"],
  ["kitchen", /\bkitchen\b|مطبخ/i, "Kitchen"],
  ["corridor", /\b(corridor|hallway|passage|hall)\b|ممر|طرقة/i, "Corridor"],
  ["walk-in-closet", /\b(walk[\s-]*in\s*closet|dressing\s*room|wardrobe)\b|غرفة\s*ملابس|دريسنج/i, "Walk-in Closet"],
  ["balcony", /\b(balcony|terrace|loggia)\b|شرفة|بلكونة/i, "Balcony"],
  ["dining-room", /\b(dining\s*room|dining)\b|غرفة\s*السفرة|سفرة|طعام/i, "Dining Room"],
  ["home-office", /\b(home\s*)?office\b|\bstudy(\s*room)?\b|مكتب|دراسة/i, "Home Office"],
  ["meeting-room", /\b(meeting|conference)\s*room\b|غرفة\s*اجتماعات/i, "Meeting Room"],
  ["utility-room", /\b(utility|laundry|storage)\s*room\b|غرفة\s*غسيل|مخزن/i, "Utility Room"],
  ["retail", /\b(retail|shop|store)\b|متجر|محل/i, "Retail Space"],
  ["restaurant", /\b(cafe|restaurant|dining\s*area)\b|مطعم|مقهى/i, "Restaurant"],
  ["entrance", /\b(entrance|foyer|lobby)\b|مدخل|ردهة/i, "Entrance"]
];

function classifyRoomLabel(value) {
  const label = String(value || "").replace(/\s+/g, " ").trim();
  const comparable = label.normalize("NFKC").replace(/[\u0640\u064B-\u065F\u0670\u06D6-\u06ED]/g, "");
  if (!label) return { roomType: "Other", category: "unknown", confidence: 0 };
  const match = ROOM_LABELS.find(([, pattern]) => pattern.test(comparable));
  return match
    ? {
      roomType: match[2],
      category: match[0],
      confidence: 0.85,
      evidence: [{ kind: "recognized-room-label", text: label }],
      labelStatus: "extracted"
    }
    : {
      roomType: label.slice(0, 80),
      category: "unknown",
      confidence: 0.25,
      evidence: [{ kind: "unclassified-source-label", text: label }],
      labelStatus: "extracted-unclassified"
    };
}

function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3
    || !points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) return null;
  let twiceArea = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    twiceArea += current[0] * next[1] - next[0] * current[1];
  }
  const area = Math.abs(twiceArea) / 2;
  return Number.isFinite(area) && area > 0 ? area : null;
}

function polygonIsSimple(points) {
  if (!Array.isArray(points) || points.length < 3
    || !points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) return false;
  const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const onSegment = (a, b, c) => Math.abs(orient(a, b, c)) <= 1e-9
    && c[0] >= Math.min(a[0], b[0]) - 1e-9 && c[0] <= Math.max(a[0], b[0]) + 1e-9
    && c[1] >= Math.min(a[1], b[1]) - 1e-9 && c[1] <= Math.max(a[1], b[1]) + 1e-9;
  const intersects = (a, b, c, d) => {
    const abC = orient(a, b, c), abD = orient(a, b, d);
    const cdA = orient(c, d, a), cdB = orient(c, d, b);
    if (((abC > 0 && abD < 0) || (abC < 0 && abD > 0))
      && ((cdA > 0 && cdB < 0) || (cdA < 0 && cdB > 0))) return true;
    return (Math.abs(abC) <= 1e-9 && onSegment(a, b, c))
      || (Math.abs(abD) <= 1e-9 && onSegment(a, b, d))
      || (Math.abs(cdA) <= 1e-9 && onSegment(c, d, a))
      || (Math.abs(cdB) <= 1e-9 && onSegment(c, d, b));
  };
  for (let left = 0; left < points.length; left += 1) {
    const leftNext = (left + 1) % points.length;
    for (let right = left + 1; right < points.length; right += 1) {
      const rightNext = (right + 1) % points.length;
      if (left === right || leftNext === right || rightNext === left) continue;
      if (intersects(points[left], points[leftNext], points[right], points[rightNext])) return false;
    }
  }
  return true;
}

function isUsablePolygon(points) {
  return Array.isArray(points) && points.length >= 3
    && points.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite));
}

function pointInPolygon(point, polygon) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) || !isUsablePolygon(polygon)) return false;
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const [x, y] = polygon[index];
    const [px, py] = polygon[previous];
    const intersects = ((y > point[1]) !== (py > point[1]))
      && (point[0] < ((px - x) * (point[1] - y)) / ((py - y) || Number.EPSILON) + x);
    if (intersects) inside = !inside;
  }
  return inside;
}

function normalizePoint(point) {
  if (Array.isArray(point) && point.length >= 2) {
    const x = Number(point[0]);
    const y = Number(point[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  }
  if (point && typeof point === "object") {
    const x = Number(point.x);
    const y = Number(point.y);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  }
  return null;
}

function normalizePolygon(points) {
  if (!Array.isArray(points)) return null;
  const normalized = points.map(normalizePoint).filter(Boolean);
  if (normalized.length < 3) return null;
  const first = normalized[0];
  const last = normalized[normalized.length - 1];
  const closedDuplicate = Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-6;
  const open = closedDuplicate ? normalized.slice(0, -1) : normalized;
  return open.length >= 3 ? open : null;
}

function deduplicateBoundaryCandidates(candidates = []) {
  const sourceCandidates = Array.isArray(candidates) ? candidates : [];
  const perimeterSamples = points => {
    const edges = points.map((point, index) => {
      const next = points[(index + 1) % points.length];
      return { start: point, end: next, length: Math.hypot(next[0] - point[0], next[1] - point[1]) };
    });
    const perimeter = edges.reduce((sum, edge) => sum + edge.length, 0);
    if (!(perimeter > 0)) return [];
    return Array.from({ length: 32 }, (_, index) => {
      let target = perimeter * index / 32;
      for (const edge of edges) {
        if (target <= edge.length) {
          const ratio = edge.length ? target / edge.length : 0;
          return [edge.start[0] + (edge.end[0] - edge.start[0]) * ratio, edge.start[1] + (edge.end[1] - edge.start[1]) * ratio];
        }
        target -= edge.length;
      }
      return edges.at(-1)?.end || [0, 0];
    });
  };
  const pointDistanceToEdge = (point, start, end) => {
    const dx = end[0] - start[0], dy = end[1] - start[1];
    const lengthSquared = dx * dx + dy * dy;
    const ratio = lengthSquared ? Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared)) : 0;
    return Math.hypot(point[0] - start[0] - ratio * dx, point[1] - start[1] - ratio * dy);
  };
  const equivalent = (left, right) => {
    const leftArea = polygonArea(left.points), rightArea = polygonArea(right.points);
    if (!leftArea || !rightArea || Math.abs(leftArea - rightArea) / Math.max(leftArea, rightArea) > 0.02) return false;
    const allPoints = [...left.points, ...right.points];
    const scale = Math.max(
      Math.max(...allPoints.map(point => point[0])) - Math.min(...allPoints.map(point => point[0])),
      Math.max(...allPoints.map(point => point[1])) - Math.min(...allPoints.map(point => point[1])),
      1
    );
    const tolerance = scale * 0.002;
    const samples = [perimeterSamples(left.points), perimeterSamples(right.points)];
    return samples[0].every(point => Math.min(...right.points.map((vertex, index) =>
      pointDistanceToEdge(point, vertex, right.points[(index + 1) % right.points.length]))) <= tolerance)
      && samples[1].every(point => Math.min(...left.points.map((vertex, index) =>
        pointDistanceToEdge(point, vertex, left.points[(index + 1) % left.points.length]))) <= tolerance);
  };
  const unique = [];
  for (const candidate of sourceCandidates) {
    if (candidate.verticesTruncated || !isUsablePolygon(candidate.points)) {
      unique.push(candidate);
      continue;
    }
    const prior = unique.find(item => isUsablePolygon(item.points) && equivalent(item, candidate));
    if (!prior) {
      unique.push(candidate);
      continue;
    }
    const source = prior.source || {};
    const otherSource = candidate.source || {};
    const sources = [...(source.evidenceSources || [source]), ...(otherSource.evidenceSources || [otherSource])]
      .filter(Boolean)
      .slice(0, 10);
    prior.source = {
      ...source,
      evidenceSources: sources,
      candidateIds: [...new Set([...(source.candidateIds || [source.candidateId].filter(Boolean)), ...(otherSource.candidateIds || [otherSource.candidateId].filter(Boolean))])]
    };
    prior.confidence = Math.max(Number(prior.confidence) || 0, Number(candidate.confidence) || 0);
    prior.reviewRequired = true;
  }
  return unique;
}

module.exports = {
  classifyRoomLabel,
  polygonArea,
  polygonIsSimple,
  isUsablePolygon,
  pointInPolygon,
  normalizePoint,
  normalizePolygon,
  deduplicateBoundaryCandidates
};
