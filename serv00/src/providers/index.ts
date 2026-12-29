import type { RunnerConfig } from "../config.js";
import type { ImageProvider } from "../types.js";
import { FluxImageProvider } from "./flux.js";
import { MockImageProvider } from "./mock.js";
import { NanoBananaProvider } from "./nano-banana.js";

export function createImageProvider(config: RunnerConfig): ImageProvider {
  switch (config.imageProvider) {
    case "nano-banana":
      return new NanoBananaProvider(config.geminiApiKey, config.geminiImageModel);
    case "flux":
      return new FluxImageProvider(
        config.fluxApiUrl,
        config.fluxApiKey,
        config.fluxModel,
      );
    case "mock":
    default:
      return new MockImageProvider();
  }
}
