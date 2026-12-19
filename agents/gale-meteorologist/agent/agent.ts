import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { defineAgent } from "eve";

const nvidia = createOpenAICompatible({
  name: "nvidia",
  baseURL: "https://integrate.api.nvidia.com/v1",
  apiKey: process.env.NVIDIA_API_KEY,
  includeUsage: true,
});

if (!process.env.NVIDIA_API_KEY) {
  throw new Error(
    "NVIDIA_API_KEY is required. Set it in .env (get a free key from build.nvidia.com).",
  );
}

export default defineAgent({
  model: nvidia("nvidia/nemotron-3.5-super-vl-120b-a12b"),
  modelContextWindowTokens: 262144,
});
