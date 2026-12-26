import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev indicator ("N" badge, bottom left) would be captured by the OBS
  // browser source on /streamout and sit on top of the bug.
  devIndicators: false,
  // The forecast renderer runs an isolated server/build so it never touches
  // the live .next directory or the live services.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
};

export default nextConfig;
