import { build } from 'vite'
await build({
  configFile:false, base:'/tg-team/', publicDir:false,
  esbuild:{jsx:'automatic'},
  build:{outDir:'server/skins/assets/tg-team',emptyOutDir:false,cssCodeSplit:false,
    rollupOptions:{input:'src/tg-team.tsx',output:{entryFileNames:'team.js',assetFileNames:'team[extname]',codeSplitting:false}}}
})
