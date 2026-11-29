import { links, profile, projects } from './content'

export default function App() {
  return (
    <>
      <a className="skip" href="#works">
        작품으로 건너뛰기
      </a>

      <header className="hero">
        <div className="wrap">
          <p className="eyebrow">포트폴리오</p>
          <h1>{profile.nickname}</h1>
          <p className="tagline">{profile.tagline}</p>
          <p className="intro">{profile.intro}</p>
        </div>
      </header>

      <main>
        <section id="works" className="wrap" aria-labelledby="works-title">
          <h2 id="works-title">작품</h2>
          <div className="cards">
            {projects.map((p) => (
              <article key={p.id} className="card">
                <h3>{p.title}</h3>
                <p>{p.summary}</p>
                <ul>
                  {p.points.map((pt) => (
                    <li key={pt}>{pt}</li>
                  ))}
                </ul>
                <ul className="tags" aria-label="사용 기술">
                  {p.tags.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
                {p.notice && <p className="notice">{p.notice}</p>}
              </article>
            ))}
          </div>
        </section>

        <section className="wrap" aria-labelledby="links-title">
          <h2 id="links-title">링크</h2>
          <ul className="links">
            {links.map((l) => (
              <li key={l.href}>
                <a href={l.href} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="wrap foot">
        <p>© {profile.nickname}</p>
      </footer>
    </>
  )
}
