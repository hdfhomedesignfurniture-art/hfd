"use strict";

const os = require("node:os");
const path = require("node:path");

const LANGUAGES = ["eng", "ara"];
const OCR_TIMEOUT_MS = 45_000;
let workerPromise = null;
let activeWorker = null;
let activeLanguage = null;
let workerGeneration = 0;

async function getWorker() {
  if (!workerPromise) {
    const generation = workerGeneration;
    const creation = (async () => {
      const { createWorker } = require("tesseract.js");
      const worker = await createWorker("eng", 1, {
        cachePath: path.join(os.tmpdir(), "hfd-tesseract-cache"),
        cacheMethod: "write",
        logger: () => {}
      });
      if (generation !== workerGeneration) {
        await worker.terminate();
        throw Object.assign(new Error("OCR worker initialization was cancelled."), { code: "ocr_cancelled" });
      }
      activeWorker = worker;
      activeLanguage = "eng";
      return worker;
    })();
    workerPromise = creation;
    try {
      return await creation;
    } catch (error) {
      if (workerPromise === creation) workerPromise = null;
      if (generation === workerGeneration) {
        activeWorker = null;
        activeLanguage = null;
      }
      throw error;
    }
  }
  return workerPromise;
}

function normalizeOcrResult(data, page, coordinateSpace, language = "eng") {
  const rawWords = (data.blocks || []).flatMap(block =>
    (block.paragraphs || []).flatMap(paragraph =>
      (paragraph.lines || []).flatMap(line => line.words || [])
    )
  );
  const words = rawWords.slice(0, 2000).map(word => ({
    text: String(word.text || "").slice(0, 160),
    confidence: Number.isFinite(Number(word.confidence)) ? Number(word.confidence) : null,
    bounds: {
      left: Number(word.bbox?.x0) || 0,
      top: Number(word.bbox?.y0) || 0,
      right: Number(word.bbox?.x1) || 0,
      bottom: Number(word.bbox?.y1) || 0
    }
  })).filter(word => word.text);
  return {
    status: "completed",
    engine: "tesseract.js",
    languages: [language],
    language,
    page,
    coordinateSpace,
    text: String(data.text || "").trim().slice(0, 12000),
    confidencePercent: Number.isFinite(Number(data.confidence)) ? Number(data.confidence) : null,
    confidenceMeaning: "OCR text-recognition confidence only; it does not verify architectural meaning or measurements.",
    words,
    wordsTruncated: rawWords.length > words.length
  };
}

async function terminateOcrWorker() {
  const worker = activeWorker;
  workerGeneration += 1;
  activeWorker = null;
  workerPromise = null;
  activeLanguage = null;
  if (worker) await worker.terminate();
}

async function recognizeImage(buffer, { page = null, coordinateSpace = "source-image-pixels", timeoutMs = OCR_TIMEOUT_MS } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw Object.assign(new Error("OCR requires a non-empty image buffer."), { code: "ocr_invalid_image", status: 400 });
  }
  let timer;
  try {
    const result = await Promise.race([
      (async () => {
        const worker = await getWorker();
        const languageResults = [];
        for (const language of LANGUAGES) {
          if (activeLanguage !== language) {
            await worker.reinitialize(language);
            activeLanguage = language;
          }
          const output = await worker.recognize(buffer, {}, { blocks: true });
          languageResults.push(normalizeOcrResult(output.data || {}, page, coordinateSpace, language));
        }
        const text = [...new Set(languageResults.map(result => result.text).filter(Boolean))].join("\n");
        const words = languageResults.flatMap(result => result.words);
        return {
          status: "completed",
          engine: "tesseract.js",
          languages: LANGUAGES,
          page,
          coordinateSpace,
          text: text.slice(0, 12000),
          confidencePercent: null,
          confidenceMeaning: "Recognition confidence is reported separately for each language. It measures text recognition only, not architectural meaning or measurement correctness.",
          languageResults,
          wordCount: words.length,
          wordsTruncated: words.length > 4000 || languageResults.some(result => result.wordsTruncated)
        };
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("OCR exceeded its processing time limit."), {
          code: "ocr_timeout",
          status: 504
        })), timeoutMs);
      })
    ]);
    return result;
  } catch (error) {
    await terminateOcrWorker();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { recognizeImage, terminateOcrWorker, normalizeOcrResult, LANGUAGES, OCR_TIMEOUT_MS };
