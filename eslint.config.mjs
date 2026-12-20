import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'

const config = [
  { ignores: ['.next/**', 'tmp/**', 'next-env.d.ts'] },
  ...nextVitals,
  ...nextTypescript,
  // 로컬 파일을 object URL로 표시하므로 next/image를 쓰지 않는다.
  { rules: { '@next/next/no-img-element': 'off' } },
]

export default config
