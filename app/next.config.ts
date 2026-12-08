import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@kevlar/sdk"],
  eslint: { ignoreDuringBuilds: true },
  poweredByHeader: false,
};

export default nextConfig;
