import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  // 스크립트와 CSS를 dist/index.html 하나에 넣어 파일을 더블클릭해도 열리게 한다.
  plugins: [react(), viteSingleFile()],
  resolve: { alias: { '@': import.meta.dirname } },
  server: { host: '127.0.0.1', port: 3040, strictPort: true },
  // light-dark() 같은 최신 CSS를 변환하지 않고 그대로 둔다.
  build: { target: 'esnext' },
})
