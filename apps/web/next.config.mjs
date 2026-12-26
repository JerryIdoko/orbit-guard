/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@orbit-guard/agent-sdk"],
  serverExternalPackages: ["@vercel/functions"],
  productionBrowserSourceMaps: false,
  async headers() {
    return [
      {
        source: "/branding/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
