"use strict";

const MAX_ANALYSIS_DIMENSION = 1600;
const MAX_ANALYSIS_PIXELS = MAX_ANALYSIS_DIMENSION * MAX_ANALYSIS_DIMENSION;
const MAX_CANDIDATES = 100;
const MAX_CONTOUR_POINTS = 512;

function otsuThreshold(gray) {
  const histogram = new Uint32Array(256);
  for (const value of gray) histogram[value] += 1;
  const total = gray.length;
  let weightedTotal = 0;
  for (let value = 0; value < 256; value += 1) weightedTotal += value * histogram[value];
  let backgroundWeight = 0;
  let backgroundTotal = 0;
  let bestVariance = -1;
  let threshold = 127;
  for (let value = 0; value < 256; value += 1) {
    backgroundWeight += histogram[value];
    if (!backgroundWeight) continue;
    const foregroundWeight = total - backgroundWeight;
    if (!foregroundWeight) break;
    backgroundTotal += value * histogram[value];
    const backgroundMean = backgroundTotal / backgroundWeight;
    const foregroundMean = (weightedTotal - backgroundTotal) / foregroundWeight;
    const variance = backgroundWeight * foregroundWeight * (backgroundMean - foregroundMean) ** 2;
    if (variance > bestVariance) {
      bestVariance = variance;
      threshold = value;
    }
  }
  return threshold;
}

function simplifyOrthogonalContour(points) {
  if (points.length <= 3) return points;
  const simplified = [];
  for (let index = 0; index < points.length; index += 1) {
    const previous = points[(index + points.length - 1) % points.length];
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if ((previous[0] === current[0] && current[0] === next[0])
      || (previous[1] === current[1] && current[1] === next[1])) continue;
    simplified.push(current);
  }
  return simplified;
}

function contourArea(points) {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index], next = points[(index + 1) % points.length];
    area += current[0] * next[1] - next[0] * current[1];
  }
  return area / 2;
}

function componentContour(label, labels, members, width, height) {
  const edges = [];
  const starts = new Map();
  const add = (x1, y1, x2, y2, direction) => {
    const index = edges.length;
    edges.push({ x1, y1, x2, y2, direction, used: false });
    const key = `${x1},${y1}`;
    if (!starts.has(key)) starts.set(key, []);
    starts.get(key).push(index);
  };
  for (const index of members) {
    const x = index % width, y = Math.floor(index / width);
    if (y === 0 || labels[index - width] !== label) add(x, y, x + 1, y, 0);
    if (x === width - 1 || labels[index + 1] !== label) add(x + 1, y, x + 1, y + 1, 1);
    if (y === height - 1 || labels[index + width] !== label) add(x + 1, y + 1, x, y + 1, 2);
    if (x === 0 || labels[index - 1] !== label) add(x, y + 1, x, y, 3);
  }
  const loops = [];
  for (let first = 0; first < edges.length; first += 1) {
    if (edges[first].used) continue;
    const points = [];
    let currentIndex = first;
    let steps = 0;
    while (currentIndex != null && !edges[currentIndex].used && steps <= edges.length) {
      const edge = edges[currentIndex];
      edge.used = true;
      points.push([edge.x1, edge.y1]);
      const key = `${edge.x2},${edge.y2}`;
      const candidates = (starts.get(key) || []).filter(index => !edges[index].used);
      if (!candidates.length) break;
      const turnPriority = direction => {
        const turn = (direction - edge.direction + 4) % 4;
        return turn === 1 ? 0 : turn === 0 ? 1 : turn === 3 ? 2 : 3;
      };
      currentIndex = candidates.sort((left, right) =>
        turnPriority(edges[left].direction) - turnPriority(edges[right].direction)
      )[0];
      steps += 1;
    }
    if (points.length >= 4) loops.push(simplifyOrthogonalContour(points));
  }
  return loops.sort((left, right) => Math.abs(contourArea(right)) - Math.abs(contourArea(left)))[0] || [];
}

function collectLongLines(dark, width, height) {
  const minimumLength = Math.max(24, Math.min(width, height) * 0.035);
  const lines = [];
  const scan = (length, crossLength, vertical) => {
    for (let cross = 0; cross < crossLength && lines.length < 2000; cross += 1) {
      let runStart = -1;
      for (let along = 0; along <= length; along += 1) {
        const isDark = along < length && (vertical ? dark[along * width + cross] : dark[cross * width + along]);
        if (isDark && runStart < 0) runStart = along;
        if ((!isDark || along === length) && runStart >= 0) {
          if (along - runStart >= minimumLength) {
            lines.push({
              type: "raster-line-candidate",
              orientation: vertical ? "vertical" : "horizontal",
              points: vertical
                ? [[cross, runStart], [cross, along - 1]]
                : [[runStart, cross], [along - 1, cross]],
              provenance: "dark-pixel-run",
              confidence: 0.15,
              reviewOnly: true
            });
          }
          runStart = -1;
        }
      }
    }
  };
  scan(width, height, false);
  scan(height, width, true);
  return lines;
}

async function analyzeRasterGeometry(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw Object.assign(new Error("A non-empty raster image is required for geometry analysis."), { status: 400 });
  }
  const sharp = require("sharp");
  const decoded = await sharp(buffer, { limitInputPixels: options.maxInputPixels || 50000000 })
    .rotate()
    .greyscale()
    .normalize()
    .resize({
      width: MAX_ANALYSIS_DIMENSION,
      height: MAX_ANALYSIS_DIMENSION,
      fit: "inside",
      withoutEnlargement: true
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = decoded.info.width;
  const height = decoded.info.height;
  const gray = decoded.data;
  if (!width || !height || gray.length !== width * height || gray.length > MAX_ANALYSIS_PIXELS) {
    throw Object.assign(new Error("The raster dimensions exceed safe geometry-analysis limits."), { status: 413, code: "raster_geometry_pixel_limit" });
  }
  const threshold = otsuThreshold(gray);
  const dark = new Uint8Array(gray.length);
  let darkPixelCount = 0;
  for (let index = 0; index < gray.length; index += 1) {
    if (gray[index] <= threshold) {
      dark[index] = 1;
      darkPixelCount += 1;
    }
  }
  const labels = new Int32Array(gray.length);
  const queue = new Int32Array(gray.length);
  const components = [];
  let componentId = 0;
  for (let seed = 0; seed < gray.length; seed += 1) {
    if (dark[seed] || labels[seed]) continue;
    componentId += 1;
    let head = 0, tail = 0;
    queue[tail++] = seed;
    labels[seed] = componentId;
    let minX = width, minY = height, maxX = 0, maxY = 0, touchesFrame = false;
    while (head < tail) {
      const index = queue[head++];
      const x = index % width, y = Math.floor(index / width);
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesFrame = true;
      const neighbors = [
        x > 0 ? index - 1 : -1,
        x + 1 < width ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y + 1 < height ? index + width : -1
      ];
      for (const neighbor of neighbors) {
        if (neighbor >= 0 && !dark[neighbor] && !labels[neighbor]) {
          labels[neighbor] = componentId;
          queue[tail++] = neighbor;
        }
      }
    }
    const areaRatio = tail / gray.length;
    if (!touchesFrame && tail >= Math.max(100, gray.length * 0.0005)
      && areaRatio <= 0.65 && maxX - minX >= 12 && maxY - minY >= 12) {
      components.push({ id: componentId, members: queue.slice(0, tail), minX, minY, maxX, maxY, area: tail });
    }
  }
  const candidates = [];
  const warnings = [];
  for (const [index, component] of components.slice(0, MAX_CANDIDATES).entries()) {
    const points = componentContour(component.id, labels, component.members, width, height);
    if (points.length < 4 || points.length > MAX_CONTOUR_POINTS) {
      warnings.push(`Enclosed raster region ${index + 1} has no safe, bounded contour and was not proposed.`);
      continue;
    }
    const normalized = points.map(([x, y]) => [
      Math.round(x * 1000 / width * 100) / 100,
      Math.round(y * 1000 / height * 100) / 100
    ]);
    candidates.push({
      source: {
        type: "RASTER_ENCLOSED_REGION",
        candidateId: `raster-region-${index + 1}`,
        page: 1,
        coordinateSpace: "normalized-1000",
        sourceCoordinateSystem: "oriented-raster-pixels",
        imageWidth: width,
        imageHeight: height
      },
      originalGeometry: {
        type: "enclosed-pixel-region-contour",
        coordinateSystem: "oriented-raster-pixels",
        points
      },
      transformedGeometry: {
        coordinateSpace: "normalized-1000",
        points: normalized
      },
      points: normalized,
      vertexCount: normalized.length,
      areaSquarePixels: component.area,
      confidence: 0.25,
      reviewRequired: true,
      uncertainty: "A thresholded, enclosed image region may be a room, symbol, furniture, or scan artifact; review against the original image."
    });
  }
  if (components.length > MAX_CANDIDATES) warnings.push(`Only the first ${MAX_CANDIDATES} enclosed regions are returned.`);
  const wallCandidates = collectLongLines(dark, width, height).slice(0, 500).map((line, index) => ({
    ...line,
    id: `raster-line-${index + 1}`,
    coordinateSpace: "normalized-1000",
    sourceCoordinateSystem: "oriented-raster-pixels",
    sourcePoints: line.points,
    points: line.points.map(([x, y]) => [Math.round(x * 1000 / width), Math.round(y * 1000 / height)])
  }));
  let minimum = 255, maximum = 0;
  for (let index = 0; index < Math.min(gray.length, 1000000); index += 1) {
    minimum = Math.min(minimum, gray[index]);
    maximum = Math.max(maximum, gray[index]);
  }
  const contrast = maximum - minimum;
  const unclear = contrast < 24 || darkPixelCount < Math.max(20, gray.length * 0.001);
  if (unclear) warnings.push("Image contrast or line evidence is too weak for reliable geometric proposals; request a clearer scan or customer review.");
  return {
    coordinateSpace: "normalized-1000",
    sourceCoordinateSystem: "oriented-raster-pixels",
    imageSize: { width, height },
    threshold,
    contrast,
    enclosedRegionCount: components.length,
    boundaryCandidates: candidates,
    wallCandidates,
    warnings,
    needsClearerImage: unclear,
    diagnostics: {
      darkPixelRatio: darkPixelCount / gray.length,
      rejectedEnclosedRegionCount: Math.max(0, components.length - candidates.length),
      openings: "Not automatically classified; gaps are not closed."
    }
  };
}

module.exports = { analyzeRasterGeometry };
