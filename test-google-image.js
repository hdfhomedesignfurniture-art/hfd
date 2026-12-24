
require("dotenv").config();

const fs = require("fs");

async function generateTestImage() {
  const apiKey = process.env.GOOGLE_AI_API_KEY;

  if (!apiKey) {
    console.error("ERROR: Google API key not found.");
    process.exit(1);
  }

  console.log("Starting HFD Google Image Test...");

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          model: "gemini-3.1-flash-image",
          input: "Create a photorealistic luxury modern living room interior for a premium furniture brand. Include an elegant beige contemporary sofa, a walnut wood coffee table, a comfortable armchair, warm natural daylight, realistic fabric textures, sophisticated neutral colors, professional architectural interior photography, wide 16:9 composition.",
          response_format: {
            type: "image",
            mime_type: "image/png",
            aspect_ratio: "16:9",
            image_size: "1K"
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Google API Error:", response.status);
      console.error(JSON.stringify(data, null, 2));
      process.exit(1);
    }

    const imageData =
      data.output_image?.data ||
      data.steps
        ?.flatMap(step => step.content || [])
        .find(item => item.type === "image")?.data;

    if (!imageData) {
      console.error("No image returned.");
      console.log(JSON.stringify(data, null, 2));
      process.exit(1);
    }

    const imageBuffer = Buffer.from(imageData, "base64");

    fs.writeFileSync(
      "hfd-google-test.png",
      imageBuffer
    );

    console.log("SUCCESS: Image generated!");
    console.log("Saved as: hfd-google-test.png");
    console.log("Image size:", imageBuffer.length, "bytes");

  } catch (error) {
    console.error("Connection Error:", error.message);
    process.exit(1);
  }
}

generateTestImage();
