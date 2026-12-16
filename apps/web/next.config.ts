import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@pixforge/shared"],
  reactStrictMode: true,
};

export default nextConfig;
