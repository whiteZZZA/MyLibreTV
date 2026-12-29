import type { NextConfig } from 'next';
import fs from 'node:fs';
import path from 'node:path';

/** 版本号以 package.json 为单一来源，构建时注入 process.env.APP_VERSION（/api/status 使用） */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const desktopBuild = process.env.LIBRETV_DESKTOP_BUILD === '1';
const nextConfig: NextConfig = {
  // 桌面安装包需要可搬移的最小 Node 服务，使用单独的构建目录避免覆盖网页端。
  // 本地 next start 维持原有配置。
  output: process.env.DOCKER_BUILD === '1' || desktopBuild ? 'standalone' : undefined,
  distDir: desktopBuild ? '.next-desktop' : process.env.LIBRETV_WEB_STAGE === '1' ? '.next-web-stage' : '.next',
  // Keep the prebuilt, embedded WASM byte string intact in production.
  serverExternalPackages: ['@jitl/quickjs-singlefile-cjs-release-sync', 'quickjs-emscripten-core', 'openhongguo'],
  reactStrictMode: true,
  env: { APP_VERSION: readAppVersion(), LIBRETV_NATIVE_BUILD: desktopBuild ? '1' : '0' },
  // Next loads its bundled Babel code frame on startup, even in a production build.
  ...(desktopBuild ? { outputFileTracingExcludes: { '/**': ['node_modules/typescript/**', 'desktop-client/**', '.libretv-private/**', '.next-desktop/**', 'desktop-client/**/.env*'] }, outputFileTracingIncludes: { '/api/hongguo/**': ['./node_modules/openhongguo/dist/**'] } } : {}),
  // 采集站/豆瓣等上游地址在运行时由用户配置，构建期无法枚举，关闭图片优化改用 <img>
  images: { unoptimized: true },
};

export default nextConfig;
