// vite.config.ts
import { defineConfig } from "file:///C:/Workspaces/Graduate/Projects/xiaoshuo%20agent/narrative-os/node_modules/.pnpm/vite@5.4.21_@types+node@22.19.19_sass@1.104.0/node_modules/vite/dist/node/index.js";
import vue from "file:///C:/Workspaces/Graduate/Projects/xiaoshuo%20agent/narrative-os/node_modules/.pnpm/@vitejs+plugin-vue@5.2.4_vi_d310b4e577fdac2f9d814429ebb7ceb2/node_modules/@vitejs/plugin-vue/dist/index.mjs";
import { resolve } from "path";
import AutoImport from "file:///C:/Workspaces/Graduate/Projects/xiaoshuo%20agent/narrative-os/node_modules/.pnpm/unplugin-auto-import@0.17.8_192919bd380b051573e5675ca2ab521f/node_modules/unplugin-auto-import/dist/vite.js";
import Components from "file:///C:/Workspaces/Graduate/Projects/xiaoshuo%20agent/narrative-os/node_modules/.pnpm/unplugin-vue-components@0.2_02ba354064f12d13d201e53684c5383a/node_modules/unplugin-vue-components/dist/vite.js";
import { ElementPlusResolver } from "file:///C:/Workspaces/Graduate/Projects/xiaoshuo%20agent/narrative-os/node_modules/.pnpm/unplugin-vue-components@0.2_02ba354064f12d13d201e53684c5383a/node_modules/unplugin-vue-components/dist/resolvers.js";
var __vite_injected_original_dirname = "C:\\Workspaces\\Graduate\\Projects\\xiaoshuo agent\\narrative-os\\apps\\studio";
var WEB_DEV_PORT = 6789;
var vite_config_default = defineConfig(({ command }) => {
  return {
    clearScreen: false,
    plugins: [
      vue(),
      AutoImport({
        resolvers: [ElementPlusResolver()],
        imports: ["vue", "vue-router", "pinia"],
        // dts 是开发期类型文件，构建期不重写（共享盘上并发回写会 EIO 打断打包）
        dts: command === "serve" ? "src/auto-imports.d.ts" : false
      }),
      Components({
        resolvers: [ElementPlusResolver({
          importStyle: "sass"
        })],
        dts: command === "serve" ? "src/components.d.ts" : false
      })
    ],
    resolve: {
      alias: {
        "@": resolve(__vite_injected_original_dirname, "src")
      }
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData: `@use "@/styles/element-theme.scss" as *;`,
          api: "modern-compiler"
          // 使用现代 Sass API，消除弃用警告
        }
      }
    },
    server: {
      port: WEB_DEV_PORT,
      strictPort: Boolean(process.env.TAURI_ENV_PLATFORM),
      host: process.env.TAURI_DEV_HOST || false,
      cors: true,
      fs: {
        allow: [resolve(__vite_injected_original_dirname, "../..")]
      },
      watch: {
        ignored: ["**/src-tauri/**"]
      }
    },
    // 生产构建剔除调试日志（保留 console.error/warn 便于线上问题定位）；dev serve 与 debug 构建不剔除
    esbuild: command === "build" && !process.env.TAURI_ENV_DEBUG ? { pure: ["console.log", "console.info", "console.debug"], drop: ["debugger"] } : {},
    build: {
      target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
      minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
      sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
      rollupOptions: {
        output: {
          // 三个体积大户单独分包：降低主包体积、提升缓存命中（库版本不变则 chunk 不变）
          manualChunks(id) {
            if (!id.includes("node_modules")) return void 0;
            if (id.includes("element-plus") || id.includes("@element-plus")) return "element-plus";
            if (id.includes("echarts") || id.includes("zrender")) return "echarts";
            if (id.includes("@tiptap") || id.includes("prosemirror")) return "tiptap";
            return void 0;
          }
        }
      }
    }
  };
});
export {
  vite_config_default as default
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsidml0ZS5jb25maWcudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImNvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9kaXJuYW1lID0gXCJDOlxcXFxXb3Jrc3BhY2VzXFxcXEdyYWR1YXRlXFxcXFByb2plY3RzXFxcXHhpYW9zaHVvIGFnZW50XFxcXG5hcnJhdGl2ZS1vc1xcXFxhcHBzXFxcXHN0dWRpb1wiO2NvbnN0IF9fdml0ZV9pbmplY3RlZF9vcmlnaW5hbF9maWxlbmFtZSA9IFwiQzpcXFxcV29ya3NwYWNlc1xcXFxHcmFkdWF0ZVxcXFxQcm9qZWN0c1xcXFx4aWFvc2h1byBhZ2VudFxcXFxuYXJyYXRpdmUtb3NcXFxcYXBwc1xcXFxzdHVkaW9cXFxcdml0ZS5jb25maWcudHNcIjtjb25zdCBfX3ZpdGVfaW5qZWN0ZWRfb3JpZ2luYWxfaW1wb3J0X21ldGFfdXJsID0gXCJmaWxlOi8vL0M6L1dvcmtzcGFjZXMvR3JhZHVhdGUvUHJvamVjdHMveGlhb3NodW8lMjBhZ2VudC9uYXJyYXRpdmUtb3MvYXBwcy9zdHVkaW8vdml0ZS5jb25maWcudHNcIjtpbXBvcnQgeyBkZWZpbmVDb25maWcsIENvbmZpZ0VudiwgVXNlckNvbmZpZyB9IGZyb20gJ3ZpdGUnXHJcbmltcG9ydCB2dWUgZnJvbSAnQHZpdGVqcy9wbHVnaW4tdnVlJ1xyXG5pbXBvcnQgeyByZXNvbHZlIH0gZnJvbSAncGF0aCdcclxuaW1wb3J0IEF1dG9JbXBvcnQgZnJvbSAndW5wbHVnaW4tYXV0by1pbXBvcnQvdml0ZSdcclxuaW1wb3J0IENvbXBvbmVudHMgZnJvbSAndW5wbHVnaW4tdnVlLWNvbXBvbmVudHMvdml0ZSdcclxuaW1wb3J0IHsgRWxlbWVudFBsdXNSZXNvbHZlciB9IGZyb20gJ3VucGx1Z2luLXZ1ZS1jb21wb25lbnRzL3Jlc29sdmVycydcclxuXHJcbi8vIFx1N0VBRlx1NjcyQ1x1NTczMFx1NUU5NFx1NzUyOFx1RkYxQVx1NkNBMVx1NjcwOVx1NjNBNVx1NTNFM1x1NTczMFx1NTc0MC9cdTRFRTNcdTc0MDYvXHU3M0FGXHU1ODgzXHU1MzNBXHU1MjA2XHVGRjBDXHU0RTBEXHU4QkZCXHU0RUZCXHU0RjU1IC5lbnYgXHU2NTg3XHU0RUY2XHUzMDAyXHJcbi8vIFx1N0FFRlx1NTNFM1x1N0VBNlx1NUI5QVx1RkYxQXdlYiBcdTVGMDBcdTUzRDEgNjc4OVx1RkYwOHBhY2thZ2UuanNvbiBkZXYgXHU4MTFBXHU2NzJDXHU0RjIwXHU1M0MyXHVGRjA5XHUzMDAxXHU2ODRDXHU5NzYyIGRldiBVSSA0NDE0XHVGRjA4dGF1cmkgXHU5MTREXHU3RjZFXHU1RjE1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbmNvbnN0IFdFQl9ERVZfUE9SVCA9IDY3ODlcclxuXHJcbi8vIGh0dHBzOi8vdml0ZWpzLmRldi9jb25maWcvXHJcbmV4cG9ydCBkZWZhdWx0IGRlZmluZUNvbmZpZygoeyBjb21tYW5kIH06IENvbmZpZ0Vudik6IFVzZXJDb25maWcgPT4ge1xyXG4gIHJldHVybiB7XHJcbiAgICBjbGVhclNjcmVlbjogZmFsc2UsXHJcbiAgICBwbHVnaW5zOiBbXHJcbiAgICAgIHZ1ZSgpLFxyXG4gICAgICBBdXRvSW1wb3J0KHtcclxuICAgICAgICByZXNvbHZlcnM6IFtFbGVtZW50UGx1c1Jlc29sdmVyKCldLFxyXG4gICAgICAgIGltcG9ydHM6IFsndnVlJywgJ3Z1ZS1yb3V0ZXInLCAncGluaWEnXSxcclxuICAgICAgICAvLyBkdHMgXHU2NjJGXHU1RjAwXHU1M0QxXHU2NzFGXHU3QzdCXHU1NzhCXHU2NTg3XHU0RUY2XHVGRjBDXHU2Nzg0XHU1RUZBXHU2NzFGXHU0RTBEXHU5MUNEXHU1MTk5XHVGRjA4XHU1MTcxXHU0RUFCXHU3NkQ4XHU0RTBBXHU1RTc2XHU1M0QxXHU1NkRFXHU1MTk5XHU0RjFBIEVJTyBcdTYyNTNcdTY1QURcdTYyNTNcdTUzMDVcdUZGMDlcclxuICAgICAgICBkdHM6IGNvbW1hbmQgPT09ICdzZXJ2ZScgPyAnc3JjL2F1dG8taW1wb3J0cy5kLnRzJyA6IGZhbHNlLFxyXG4gICAgICB9KSxcclxuICAgICAgQ29tcG9uZW50cyh7XHJcbiAgICAgICAgcmVzb2x2ZXJzOiBbRWxlbWVudFBsdXNSZXNvbHZlcih7XHJcbiAgICAgICAgICBpbXBvcnRTdHlsZTogJ3Nhc3MnLFxyXG4gICAgICAgIH0pXSxcclxuICAgICAgICBkdHM6IGNvbW1hbmQgPT09ICdzZXJ2ZScgPyAnc3JjL2NvbXBvbmVudHMuZC50cycgOiBmYWxzZSxcclxuICAgICAgfSksXHJcbiAgICBdLFxyXG4gICAgcmVzb2x2ZToge1xyXG4gICAgICBhbGlhczoge1xyXG4gICAgICAgICdAJzogcmVzb2x2ZShfX2Rpcm5hbWUsICdzcmMnKSxcclxuICAgICAgfSxcclxuICAgIH0sXHJcbiAgICBjc3M6IHtcclxuICAgICAgcHJlcHJvY2Vzc29yT3B0aW9uczoge1xyXG4gICAgICAgIHNjc3M6IHtcclxuICAgICAgICAgIGFkZGl0aW9uYWxEYXRhOiBgQHVzZSBcIkAvc3R5bGVzL2VsZW1lbnQtdGhlbWUuc2Nzc1wiIGFzICo7YCxcclxuICAgICAgICAgIGFwaTogJ21vZGVybi1jb21waWxlcicsIC8vIFx1NEY3Rlx1NzUyOFx1NzNCMFx1NEVFMyBTYXNzIEFQSVx1RkYwQ1x1NkQ4OFx1OTY2NFx1NUYwM1x1NzUyOFx1OEI2Nlx1NTQ0QVxyXG4gICAgICAgIH0sXHJcbiAgICAgIH0sXHJcbiAgICB9LFxyXG4gICAgc2VydmVyOiB7XG4gICAgICBwb3J0OiBXRUJfREVWX1BPUlQsXHJcbiAgICAgIHN0cmljdFBvcnQ6IEJvb2xlYW4ocHJvY2Vzcy5lbnYuVEFVUklfRU5WX1BMQVRGT1JNKSxcclxuICAgICAgaG9zdDogcHJvY2Vzcy5lbnYuVEFVUklfREVWX0hPU1QgfHwgZmFsc2UsXHJcbiAgICAgIGNvcnM6IHRydWUsXG4gICAgICBmczoge1xuICAgICAgICBhbGxvdzogW3Jlc29sdmUoX19kaXJuYW1lLCAnLi4vLi4nKV0sXG4gICAgICB9LFxuICAgICAgd2F0Y2g6IHtcclxuICAgICAgICBpZ25vcmVkOiBbJyoqL3NyYy10YXVyaS8qKiddLFxyXG4gICAgICB9LFxyXG4gICAgfSxcclxuICAgIC8vIFx1NzUxRlx1NEVBN1x1Njc4NFx1NUVGQVx1NTI1NFx1OTY2NFx1OEMwM1x1OEJENVx1NjVFNVx1NUZEN1x1RkYwOFx1NEZERFx1NzU1OSBjb25zb2xlLmVycm9yL3dhcm4gXHU0RkJGXHU0RThFXHU3RUJGXHU0RTBBXHU5NUVFXHU5ODk4XHU1QjlBXHU0RjREXHVGRjA5XHVGRjFCZGV2IHNlcnZlIFx1NEUwRSBkZWJ1ZyBcdTY3ODRcdTVFRkFcdTRFMERcdTUyNTRcdTk2NjRcclxuICAgIGVzYnVpbGQ6XHJcbiAgICAgIGNvbW1hbmQgPT09ICdidWlsZCcgJiYgIXByb2Nlc3MuZW52LlRBVVJJX0VOVl9ERUJVR1xyXG4gICAgICAgID8geyBwdXJlOiBbJ2NvbnNvbGUubG9nJywgJ2NvbnNvbGUuaW5mbycsICdjb25zb2xlLmRlYnVnJ10sIGRyb3A6IFsnZGVidWdnZXInXSB9XHJcbiAgICAgICAgOiB7fSxcclxuICAgIGJ1aWxkOiB7XHJcbiAgICAgIHRhcmdldDogcHJvY2Vzcy5lbnYuVEFVUklfRU5WX1BMQVRGT1JNID09PSAnd2luZG93cycgPyAnY2hyb21lMTA1JyA6ICdzYWZhcmkxMycsXHJcbiAgICAgIG1pbmlmeTogcHJvY2Vzcy5lbnYuVEFVUklfRU5WX0RFQlVHID8gZmFsc2UgOiAnZXNidWlsZCcsXHJcbiAgICAgIHNvdXJjZW1hcDogQm9vbGVhbihwcm9jZXNzLmVudi5UQVVSSV9FTlZfREVCVUcpLFxyXG4gICAgICByb2xsdXBPcHRpb25zOiB7XHJcbiAgICAgICAgb3V0cHV0OiB7XHJcbiAgICAgICAgICAvLyBcdTRFMDlcdTRFMkFcdTRGNTNcdTc5RUZcdTU5MjdcdTYyMzdcdTUzNTVcdTcyRUNcdTUyMDZcdTUzMDVcdUZGMUFcdTk2NERcdTRGNEVcdTRFM0JcdTUzMDVcdTRGNTNcdTc5RUZcdTMwMDFcdTYzRDBcdTUzNDdcdTdGMTNcdTVCNThcdTU0N0RcdTRFMkRcdUZGMDhcdTVFOTNcdTcyNDhcdTY3MkNcdTRFMERcdTUzRDhcdTUyMTkgY2h1bmsgXHU0RTBEXHU1M0Q4XHVGRjA5XHJcbiAgICAgICAgICBtYW51YWxDaHVua3MoaWQ6IHN0cmluZykge1xyXG4gICAgICAgICAgICBpZiAoIWlkLmluY2x1ZGVzKCdub2RlX21vZHVsZXMnKSkgcmV0dXJuIHVuZGVmaW5lZDtcclxuICAgICAgICAgICAgaWYgKGlkLmluY2x1ZGVzKCdlbGVtZW50LXBsdXMnKSB8fCBpZC5pbmNsdWRlcygnQGVsZW1lbnQtcGx1cycpKSByZXR1cm4gJ2VsZW1lbnQtcGx1cyc7XHJcbiAgICAgICAgICAgIGlmIChpZC5pbmNsdWRlcygnZWNoYXJ0cycpIHx8IGlkLmluY2x1ZGVzKCd6cmVuZGVyJykpIHJldHVybiAnZWNoYXJ0cyc7XHJcbiAgICAgICAgICAgIGlmIChpZC5pbmNsdWRlcygnQHRpcHRhcCcpIHx8IGlkLmluY2x1ZGVzKCdwcm9zZW1pcnJvcicpKSByZXR1cm4gJ3RpcHRhcCc7XHJcbiAgICAgICAgICAgIC8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1NEUwRFx1ODk4MVx1N0VEOSBAdnVlLWZsb3cvQHZ1ZXVzZS9kMyBcdTUwNUFcdTVGM0FcdTUyMzZcdTUyMDZcdTdFQzRcdTIwMTRcdTIwMTRcdTRFMEVcdTUxNjVcdTUzRTNcdTk0RkVcdTUxNzFcdTRFQUJcdTRGOURcdThENTZcdTY1RjZcdTRGMUFcclxuICAgICAgICAgICAgLy8gXHU5MDIwXHU2MjEwXHU1MTY1XHU1M0UzXHUyMTk0XHU1MjA2XHU3RUM0XHU1NzU3XHU1RkFBXHU3M0FGXHU1MjFEXHU1OUNCXHU1MzE2XHVGRjBDXHU3NTFGXHU0RUE3XHU1NDJGXHU1MkE4XHU3NkY0XHU2M0E1IFREWiBcdTc2N0RcdTVDNEZcdUZGMDgyMDI2LTA4LTMwIFx1NUI5RVx1NkQ0Qlx1RkYwOVx1MzAwMlxyXG4gICAgICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9LFxyXG4gICAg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
