import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// GitHub Pages 프로젝트 주소(/저장소명/)에 배포할 때는 빌드 시 BASE_PATH=/저장소명/ 을 준다.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
})
