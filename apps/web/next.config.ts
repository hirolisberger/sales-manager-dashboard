import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  ...(process.env.LAMBDA_BUILD === "1"
    ? { output: "standalone" as const }
    : {}),
};

export default nextConfig;
