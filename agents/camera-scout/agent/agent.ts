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

// Vision model (the meteorologists' model) so camera_snapshot frames can be read.
// defaultTools: false: no bash or file tools, so the only way to change the
// camera-sources cache is camera_record_source, which enforces the licence rules.
export default defineAgent({
  defaultTools: false,
  model: nvidia("nvidia/nemotron-3.5-super-vl-120b-a12b"),
  modelContextWindowTokens: 262144,
});
