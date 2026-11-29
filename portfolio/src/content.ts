// 페이지에 보이는 모든 글은 이 파일에서 고친다.
// 공개해도 되는 것만 적는다: 닉네임, 한 줄 소개, 작품 설명, GitHub 링크. (CLAUDE.md의 공개 페이지 규칙 참고)

export type Project = {
  id: string
  title: string
  summary: string
  points: string[]
  tags: string[]
  notice?: string
}

export const profile = {
  nickname: '마이다스',
  tagline: '시스템 개발을 잘하는 아저씨',
  intro: '필요한 일을 찾아 직접 만들어 쓰는 사람입니다. 아래는 최근에 만든 작품 두 가지입니다.',
}

export const projects: Project[] = [
  {
    id: 'earnings-brief',
    title: '실적 브리핑 스킬',
    summary:
      '회사의 분기 실적을 모으고, 검증하고, 브리핑과 추이 차트까지 만드는 Claude Code 스킬입니다. 에이전트 6개를 오케스트레이터가 조율합니다.',
    points: [
      '수집, 검증, 작성, 시각화, 예측 기록을 에이전트 6개로 나누고 독립된 일은 병렬로 실행',
      '수집한 쪽과 검증하는 쪽을 분리해서 잘못 읽은 수치를 단계 중간에 걸러냄',
      '모든 수치를 값, 출처, 상태(확인됨·단일 출처·미확인·불일치)로 묶어서 확인하지 못한 값이 숨지 않게 함',
      '핵심 수치가 어긋나면 다음 단계로 넘기지 않는 관문 규칙과 진행률 표시',
    ],
    tags: ['Claude Code', '멀티 에이전트', '데이터 검증'],
    notice: '정보 제공용 도구이며 투자 조언을 하지 않습니다.',
  },
  {
    id: 'pharmacy-finder',
    title: '약국 찾기 앱',
    summary:
      '급하게 약이 필요할 때 지금 문 연 가까운 약국을 찾고, 전화하고, 근처 주차 정보와 길 안내까지 한 화면에서 이어 주는 웹 앱입니다.',
    points: [
      '지역이나 약국 이름으로 전국 약국을 검색하고 목록과 지도로 확인',
      '영업 상태 배지, 전화 연결, 지도 앱 길찾기 연결',
      '약국 근처 주차장과 건물 주차 정보 표시',
      '창고형 약국 직접 지정, 최근 검색 자동완성(기기 안에만 저장)',
    ],
    tags: ['React', 'TypeScript', 'Vite', '공공 데이터'],
    notice: '표시된 영업시간 등은 참고 정보이며 실제와 다를 수 있습니다. 방문 전 전화로 확인하세요.',
  },
]

export const links = [
  { label: 'GitHub', href: 'https://github.com/chajongman-dot' },
]
