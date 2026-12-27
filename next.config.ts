import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev indicator ("N" badge, bottom left) would be captured by the OBS
  // browser source on /streamout and sit on top of the bug.
  devIndicators: false,
};

export default nextConfig;
