
require("dotenv").config();

async function testGoogleAI() {
  const apiKey = process.env.GOOGLE_AI_API_KEY;

  if (!apiKey) {
    console.error("ERROR: GOOGLE_AI_API_KEY not found in .env");
    process.exit(1);
  }

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models",
      {
        headers: { "x-goog-api-key": apiKey }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Google API Error:", data);
      process.exit(1);
    }

    const models = (data.models || []).filter(model =>
      (model.supportedGenerationMethods || [])
        .includes("generateContent")
    );

    console.log("SUCCESS: Google API Key is working!");
    console.log("Available Gemini models:");

    models.forEach(model => console.log(model.name));

  } catch (error) {
    console.error("Connection Error:", error.message);
    process.exit(1);
  }
}

testGoogleAI();
