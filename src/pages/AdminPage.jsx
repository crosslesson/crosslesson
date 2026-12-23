import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useTitle } from '../hooks/useTitle'
import { getNicknames, isAdmin, listApplications, listMembers, listVisits, MAX_VISITS, purgeOldVisits } from '../services/adminService'
import { displayName } from '../data/displayName.js'
import { categoryName } from '../data/categories'
import { splitBotVisits } from '../data/botVisits.js'
import { setNoTrack } from '../services/analytics'

const PERIODS = [
  { key: 'today', label: '오늘' },
  { key: '7', label: '7일' },
  { key: '30', label: '30일' },
  { key: '90', label: '90일' },
]

function sinceOf(key) {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  if (key !== 'today') d.setDate(d.getDate() - (Number(key) - 1))
  return d.getTime()
}

const SEARCH = [
  [/(^|\.)google\./, 'Google'], [/(^|\.)naver\.com$/, '네이버'], [/(^|\.)daum\.net$/, '다음'], [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)yahoo\./, 'Yahoo'], [/duckduckgo\.com$/, 'DuckDuckGo'], [/(^|\.)zum\.com$/, '줌'], [/(^|\.)nate\.com$/, '네이트'],
]
const SOCIAL = [
  [/instagram\.com$/, '인스타그램'], [/facebook\.com$|fb\.com$/, '페이스북'], [/kakao\.com$|kakaocdn/, '카카오'],
  [/^t\.co$|twitter\.com$|^x\.com$/, 'X(트위터)'], [/youtube\.com$|youtu\.be$/, '유튜브'], [/band\.us$/, '밴드'],
  [/threads\.(net|com)$/, '스레드'], [/blog\.naver\.com$|cafe\.naver\.com$/, '네이버 블로그·카페'],
]

// 세션 첫 화면 기록으로 유입 채널을 정합니다.
function channelOf(v) {
  if (v.source) return { channel: '캠페인(UTM)', detail: [v.source, v.medium, v.campaign].filter(Boolean).join(' / ') }
  const ref = v.ref || ''
  if (ref) {
    for (const [re, name] of SOCIAL) if (re.test(ref)) return { channel: 'SNS·커뮤니티', detail: name }
    for (const [re, name] of SEARCH) if (re.test(ref)) return { channel: '검색', detail: name }
    if (ref.includes('crosslesson') || ref.includes('croesson2026')) return { channel: '내부 이동', detail: ref }
    return { channel: '다른 사이트', detail: ref }
  }
  if (v.app) return { channel: '안드로이드 앱', detail: '앱' }
  return { channel: '직접 방문', detail: '주소 입력·즐겨찾기·메신저 등' }
}

const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['ko'], { type: 'region' }) : null
const languageNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['ko'], { type: 'language' }) : null
const countryName = (c) => (c ? `${regionNames?.of(c) ?? c} (${c})` : '알 수 없음')
const languageName = (l) => {
  if (!l) return '알 수 없음'
  try {
    return `${languageNames?.of(l.split('-')[0]) ?? l} (${l})`
  } catch {
    return l
  }
}
const DEVICE = { mobile: '휴대폰', tablet: '태블릿', desktop: 'PC' }
const pageName = (p) => (/^\/lesson\/\d+$/.test(p) ? '레슨 상세 /lesson/…' : /^\/lesson\/\d+\/edit$/.test(p) ? '레슨 수정' : p)

function countBy(items, keyFn) {
  const m = new Map()
  for (const it of items) {
    const k = keyFn(it)
    m.set(k, (m.get(k) ?? 0) + 1)
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

function summarize(visits) {
  const bySession = new Map()
  for (const v of [...visits].sort((a, b) => a.t - b.t)) {
    const s = bySession.get(v.sid)
    if (s) {
      s.pages += 1
      if (!s.uid && v.uid) s.uid = v.uid
    } else bySession.set(v.sid, { ...v, uid: v.uid || '', ...channelOf(v), pages: 1 })
  }
  const sessions = [...bySession.values()]
  // 로그인하기 전 방문도 같은 기기(방문자 번호)에서 로그인한 기록이 있으면 그 회원으로 봅니다.
  const vidUid = new Map()
  for (const v of visits) if (v.uid && !vidUid.has(v.vid)) vidUid.set(v.vid, v.uid)
  for (const s of sessions) if (!s.uid && vidUid.has(s.vid)) { s.uid = vidUid.get(s.vid); s.uidGuess = true }
  const days = countBy(sessions, (s) => new Date(s.t).toLocaleDateString('sv-SE')).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  return {
    pageviews: visits.length,
    sessions,
    visitors: new Set(visits.map((v) => v.vid)).size,
    newVisitors: sessions.filter((s) => s.newVisitor).length,
    days,
    channels: countBy(sessions, (s) => s.channel),
    sources: countBy(sessions.filter((s) => !['직접 방문', '안드로이드 앱'].includes(s.channel)), (s) => `${s.channel} · ${s.detail}`),
    refPages: countBy(sessions.filter((s) => s.ref && s.channel !== '내부 이동'), (s) => s.ref + (s.refPath && s.refPath !== '/' ? s.refPath : '')),
    entries: countBy(sessions, (s) => pageName(s.path)),
    pages: countBy(visits, (v) => pageName(v.path)),
    countries: countBy(sessions, (s) => countryName(s.country)),
    languages: countBy(sessions, (s) => languageName(s.lang)),
    devices: countBy(sessions, (s) => DEVICE[s.device] ?? s.device),
    os: countBy(sessions, (s) => s.os),
    browsers: countBy(sessions, (s) => s.browser),
    keywords: countBy(sessions.filter((s) => s.keyword), (s) => `${s.keyword} (${s.detail})`),
    unknownUa: countBy(visits.filter((v) => v.ua), (v) => v.ua),
    platforms: countBy(sessions, (s) => (s.app ? '안드로이드 앱' : '웹')),
    signedIn: sessions.filter((s) => s.signedIn).length,
  }
}

// 불러오기 공통: 데이터·오류·다시 불러오기
function useLoad(load, deps, errorText) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setData(null)
    setError('')
    load()
      .then((d) => alive && setData(d))
      .catch((e) => {
        console.error(e)
        if (alive) setError(errorText)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  return { data, error, reload: () => setTick((t) => t + 1) }
}

function RefreshButton({ onClick, loading }) {
  return (
    <button type="button" className="chip admin-tool" onClick={onClick} disabled={loading} title="다시 불러오기">
      {loading ? '불러오는 중…' : '새로고침'}
    </button>
  )
}

// 엑셀에서 한글이 깨지지 않게 BOM 을 붙여 CSV 로 저장합니다.
function downloadCsv(name, header, rows) {
  const cell = (v) => {
    const t = v == null ? '' : String(v)
    return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t
  }
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `${name}-${new Date().toLocaleDateString('sv-SE')}.csv` })
  document.body.append(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function SearchBox({ value, onChange, placeholder }) {
  return (
    <input
      type="search"
      className="admin-search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
    />
  )
}

const matches = (q, ...fields) => {
  const k = q.trim().toLowerCase()
  return !k || fields.some((f) => String(f ?? '').toLowerCase().includes(k))
}

function Table({ title, rows, total, unit = '방문', limit = 10 }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, limit)
  return (
    <section className="admin-card">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">기록이 없어요.</p>
      ) : (
        <table className="admin-table">
          <tbody>
            {shown.map(([name, n]) => (
              <tr key={name}>
                <td className="admin-name">
                  <span className="admin-bar" style={{ width: `${(n / rows[0][1]) * 100}%` }} />
                  <span>{name}</span>
                </td>
                <td className="admin-num">{n.toLocaleString()}</td>
                <td className="admin-pct">{total ? `${Math.round((n / total) * 100)}%` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > limit && (
        <button type="button" className="admin-more" onClick={() => setAll(!all)}>
          {all ? '접기' : `전체 ${rows.length}개 보기`}
        </button>
      )}
      <p className="admin-unit">단위: {unit}</p>
    </section>
  )
}

export default function AdminPage() {
  useTitle('관리자')
  const { user } = useAuth()
  const [allowed, setAllowed] = useState(null)

  useEffect(() => {
    let alive = true
    isAdmin(user?.uid).then((ok) => {
      if (!alive) return
      setAllowed(ok)
      if (ok) {
        setNoTrack()
        purgeOldVisits().catch((e) => console.warn('오래된 기록 정리 실패:', e))
      }
    })
    return () => {
      alive = false
    }
  }, [user?.uid])

  if (allowed === null) return <p className="empty">확인하는 중…</p>
  if (!allowed) return <p className="empty">이 페이지를 볼 권한이 없어요.</p>

  return (
    <div className="admin">
      <AdminNav />
      <section id="admin-members" className="admin-section">
        <MembersView />
      </section>
      <hr className="admin-divider" />
      <section id="admin-apps" className="admin-section">
        <ApplicationsView />
      </section>
      <hr className="admin-divider" />
      <section id="admin-visits" className="admin-section">
        <VisitsView />
      </section>
    </div>
  )
}

const NAV = [
  { id: 'admin-members', label: '회원', icon: <><circle cx="9" cy="8" r="3.2" /><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" /><circle cx="17" cy="9" r="2.4" /><path d="M16 13.6c2.9.2 5 2.1 5 5.4" /></> },
  { id: 'admin-apps', label: '신청', icon: <><rect x="3" y="5.5" width="18" height="13" rx="2" /><path d="m3.5 7 8.5 6.5L20.5 7" /></> },
  { id: 'admin-visits', label: '방문', icon: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></> },
  { id: 'admin-recent', label: '최근', icon: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></> },
  { id: 'admin-sources', label: '유입', icon: <><circle cx="12" cy="12" r="8.5" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></> },
]

// 화면 위에 붙는 메뉴: 누르면 그 영역으로 이동하고, 지금 보고 있는 영역을 표시합니다.
function AdminNav() {
  const [active, setActive] = useState(NAV[0].id)
  const [top, setTop] = useState(0)

  useEffect(() => {
    const header = document.querySelector('.header')
    const update = () => setTop(header?.offsetHeight ?? 0)
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  useEffect(() => {
    const onScroll = () => {
      const line = top + (document.querySelector('.admin-tabs')?.offsetHeight ?? 56) + 40
      let current = NAV[0].id
      for (const n of NAV) {
        const el = document.getElementById(n.id)
        if (el && el.getBoundingClientRect().top <= line) current = n.id
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = NAV.at(-1).id
      setActive(current)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [top])

  function go(id) {
    const el = document.getElementById(id)
    if (!el) return
    // 고정 메뉴 높이만큼 + 여백 20px 아래에 제목이 오도록
    const navH = document.querySelector('.admin-tabs')?.offsetHeight ?? 56
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - top - navH - 20, behavior: 'instant' })
  }

  return (
    <nav className="admin-tabs" style={{ top }}>
      {NAV.map((n) => (
        <button key={n.id} type="button" className={active === n.id ? 'on' : ''} onClick={() => go(n.id)}>
          <svg className="admin-tab-icon" viewBox="0 0 24 24" aria-hidden="true">{n.icon}</svg>
          <span>{n.label}</span>
        </button>
      ))}
    </nav>
  )
}

function VisitsView() {
  const [nicknames, setNicknames] = useState({})
  const [period, setPeriod] = useState('7')
  const { data: visits, error, reload } = useLoad(() => listVisits(sinceOf(period)), [period], '접속 기록을 불러오지 못했어요.')

  useEffect(() => {
    if (!visits) return
    let alive = true
    getNicknames(visits.map((x) => x.uid)).then((names) => alive && setNicknames(names))
    return () => {
      alive = false
    }
  }, [visits])

  // 봇으로 보이는 방문은 빼고 집계합니다 (필요하면 포함해서 볼 수 있음).
  const [withBots, setWithBots] = useState(false)
  const split = useMemo(() => (visits ? splitBotVisits(visits) : null), [visits])
  const s = useMemo(() => (split ? summarize(withBots ? visits : split.kept) : null), [visits, split, withBots])

  const total = s?.sessions.length ?? 0
  const maxDay = Math.max(1, ...(s?.days.map((d) => d[1]) ?? [1]))

  return (
    <>
      <div className="admin-head">
        <h1>접속 기록</h1>
        <div className="admin-periods" role="tablist">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" className={period === p.key ? 'chip on' : 'chip'} onClick={() => setPeriod(p.key)}>
              {p.label}
            </button>
          ))}
          <RefreshButton onClick={reload} loading={!visits && !error} />
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {!s && !error && <p className="empty">불러오는 중…</p>}
      {s && (
        <>
          {visits.length >= MAX_VISITS && (
            <p className="error">최근 {MAX_VISITS.toLocaleString()}건까지만 집계했어요. 기간을 줄여 보세요.</p>
          )}
          {split.botSessions > 0 && (
            <p className="admin-note muted">
              봇으로 보이는 방문 {split.botSessions.toLocaleString()}건(페이지뷰 {split.botPageviews.toLocaleString()}건)
              {withBots ? '을 포함해서 보고 있어요. ' : '은 뺐어요. '}
              <button type="button" className="admin-more" onClick={() => setWithBots(!withBots)}>
                {withBots ? '빼고 보기' : '포함해서 보기'}
              </button>
            </p>
          )}
          <div className="admin-stats">
            <div><strong>{s.visitors.toLocaleString()}</strong><span>방문자</span></div>
            <div><strong>{total.toLocaleString()}</strong><span>방문(세션)</span></div>
            <div><strong>{s.pageviews.toLocaleString()}</strong><span>페이지뷰</span></div>
            <div><strong>{total ? Math.round((s.newVisitors / total) * 100) : 0}%</strong><span>첫 방문</span></div>
            <div><strong>{total ? (s.pageviews / total).toFixed(1) : 0}</strong><span>방문당 화면</span></div>
            <div><strong>{total ? Math.round((s.signedIn / total) * 100) : 0}%</strong><span>로그인 상태</span></div>
          </div>

          {s.days.length > 1 && (
            <section className="admin-card">
              <h2>날짜별 방문</h2>
              <div className="admin-days">
                {s.days.map(([day, n]) => (
                  <div key={day} className="admin-day" title={`${day}: ${n}`}>
                    <span className="admin-day-n">{n}</span>
                    <span className="admin-day-bar" style={{ height: `${(n / maxDay) * 100}%` }} />
                    <span className="admin-day-label">{day.slice(5).replace('-', '/')}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="admin-card" id="admin-recent">
            <h2>최근 방문</h2>
            <div className="table-wrap">
              <table className="admin-recent admin-stack recent">
                <thead>
                  <tr><th>시각</th><th>닉네임</th><th>유입</th><th>첫 화면</th><th>화면 수</th><th>국가</th><th>언어</th><th>기기</th></tr>
                </thead>
                <tbody>
                  {[...s.sessions].reverse().slice(0, 50).map((v) => (
                    <tr key={v.sid}>
                      <td className="c-time">{new Date(v.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                      <td className="c-nick">
                        {v.uid ? (
                          <span className={v.uidGuess ? 'muted' : ''} title={v.uidGuess ? '같은 기기에서 로그인한 회원 (이 방문은 로그인 전)' : ''}>
                            {nicknames[v.uid] ? displayName(nicknames[v.uid]) : '회원'}{v.uidGuess ? ' *' : ''}
                          </span>
                        ) : (
                          <span className="muted">-</span>
                        )}
                      </td>
                      <td className="c-src">{v.channel === v.detail ? v.channel : `${v.channel} · ${v.detail}`}{v.keyword ? ` · "${v.keyword}"` : ''}</td>
                      <td className="c-page">{pageName(v.path)}</td>
                      <td className="c-pages">{v.pages}</td>
                      <td className="c-meta">{v.country || '-'}</td>
                      <td className="c-meta">{v.lang || '-'}</td>
                      <td className="c-meta c-dev">{[DEVICE[v.device], v.os, v.browser].filter(Boolean).join(' · ')}{v.newVisitor ? ' · 첫 방문' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="admin-grid" id="admin-sources">
            <Table title="유입 채널" rows={s.channels} total={total} />
            <Table title="유입 출처" rows={s.sources} total={total} />
            <Table title="유입 검색어 (검색 사이트가 넘겨 준 것만)" rows={s.keywords} total={total} />
            <Table title="들어온 페이지(외부 링크)" rows={s.refPages} total={total} />
            <Table title="첫 화면" rows={s.entries} total={total} />
            <Table title="많이 본 화면" rows={s.pages} total={s.pageviews} unit="페이지뷰" />
            <Table title="국가(추정)" rows={s.countries} total={total} />
            <Table title="언어" rows={s.languages} total={total} />
            <Table title="웹 / 앱" rows={s.platforms} total={total} />
            <Table title="기기" rows={s.devices} total={total} />
            <Table title="운영체제" rows={s.os} total={total} />
            <Table title="브라우저" rows={s.browsers} total={total} />
            <Table title="분류 못한 기기 원문 (기타·Linux PC)" rows={s.unknownUa} unit="페이지뷰" limit={5} />
          </div>
        </>
      )}
    </>
  )
}

const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' }) : '-')
const fmtDateTime = (t) =>
  t ? new Date(t).toLocaleString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'
const DAY = 24 * 3600 * 1000

function MembersView() {
  const { data: rows, error, reload } = useLoad(listMembers, [], '회원 목록을 불러오지 못했어요.')
  const [kind, setKind] = useState('new')
  const [q, setQ] = useState('')

  const now = Date.now()
  const fresh = rows?.filter((r) => !r.legacy) ?? []
  const returning = rows?.filter((r) => r.legacy) ?? []
  const shown = (kind === 'new' ? fresh : returning).filter((r) => matches(q, r.nickname, r.email, r.intro))

  function exportCsv() {
    downloadCsv(
      kind === 'new' ? '회원-신규가입' : '회원-기존회원',
      ['가입일', '닉네임', '이메일', '최근 로그인', '레슨 수', '소개'],
      shown.map((r) => [fmtDateTime(r.joinedAt), r.nickname, r.email, fmtDateTime(r.lastLoginAt), r.lessons, r.intro]),
    )
  }

  return (
    <>
      <div className="admin-head">
        <h1>회원</h1>
        <div className="admin-periods">
          <button type="button" className={kind === 'new' ? 'chip on' : 'chip'} onClick={() => setKind('new')}>신규 가입</button>
          <button type="button" className={kind === 'legacy' ? 'chip on' : 'chip'} onClick={() => setKind('legacy')}>돌아온 기존 회원</button>
          <RefreshButton onClick={reload} loading={!rows && !error} />
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {!rows && !error && <p className="empty">불러오는 중…</p>}
      {rows && (
        <>
          <div className="admin-stats">
            <div><strong>{fresh.length.toLocaleString()}</strong><span>신규 가입 (전체)</span></div>
            <div><strong>{fresh.filter((r) => r.joinedAt >= now - 7 * DAY).length}</strong><span>최근 7일 가입</span></div>
            <div><strong>{fresh.filter((r) => r.joinedAt >= now - 30 * DAY).length}</strong><span>최근 30일 가입</span></div>
          </div>
          <section className="admin-card">
            <div className="admin-card-head">
              <h2>{kind === 'new' ? '신규 가입자' : '돌아온 기존 회원'} ({shown.length})</h2>
              <div className="admin-tools">
                <SearchBox value={q} onChange={setQ} placeholder="닉네임·이메일·소개 검색" />
                <button type="button" className="chip admin-tool" onClick={exportCsv} disabled={shown.length === 0}>CSV</button>
              </div>
            </div>
            {shown.length === 0 ? (
              <p className="muted">{q ? '검색 결과가 없어요.' : '아직 없어요.'}</p>
            ) : (
              <div className="table-wrap">
                <table className="admin-recent admin-stack members">
                  <thead>
                    <tr><th>가입일</th><th>닉네임</th><th>이메일</th><th>최근 로그인</th><th>레슨</th><th>소개</th></tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.uid}>
                        <td className="c-date">{fmtDate(r.joinedAt)}</td>
                        <td className="c-nick">{r.nickname || <span className="muted">미설정</span>}</td>
                        <td className="c-email">{r.email ? <a href={`mailto:${r.email}`}>{r.email}</a> : '-'}</td>
                        <td className="c-login">{fmtDateTime(r.lastLoginAt)}</td>
                        <td className="c-lessons">{r.lessons}</td>
                        <td className="admin-intro c-intro">{r.intro || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  )
}

const APP_STATUS = { pending: '답변 대기', accepted: '수락', rejected: '거절' }

// 레슨 신청 현황 (읽기만)
function ApplicationsView() {
  const { data: apps, error, reload } = useLoad(() => listApplications(), [], '레슨 신청을 불러오지 못했어요.')
  const [open, setOpen] = useState(null)
  const [status, setStatus] = useState('all')
  const [q, setQ] = useState('')

  const now = Date.now()
  const count = (fn) => apps?.filter(fn).length ?? 0
  const shown = (apps ?? []).filter(
    (a) => (status === 'all' || a.status === status) && matches(q, a.applicantName, a.ownerName, `#${a.lessonNo}`, a.message, a.reply),
  )

  function exportCsv() {
    downloadCsv(
      '레슨신청',
      ['신청일', '신청자', '레슨 번호', '가르칠 과목', '배울 과목', '작성자', '상태', '메시지', '답장'],
      shown.map((a) => [
        fmtDateTime(a.createdAt),
        displayName(a.applicantName),
        a.lessonNo,
        a.lessonTeach ? categoryName(a.lessonTeach) : '',
        (a.lessonLearns ?? []).map(categoryName).join(', '),
        displayName(a.ownerName),
        APP_STATUS[a.status] ?? a.status,
        a.message,
        a.reply ?? '',
      ]),
    )
  }

  return (
    <>
      <div className="admin-head">
        <h1>레슨 신청</h1>
        <div className="admin-periods">
          <RefreshButton onClick={reload} loading={!apps && !error} />
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {!apps && !error && <p className="empty">불러오는 중…</p>}
      {apps && (
        <>
          <div className="admin-stats">
            <div><strong>{apps.length}</strong><span>{apps.length >= 200 ? '최근 신청 200건' : '전체 신청'}</span></div>
            <div><strong>{count((a) => a.createdAt >= now - 7 * DAY)}</strong><span>최근 7일</span></div>
            <div><strong>{count((a) => a.status === 'pending')}</strong><span>답변 대기</span></div>
            <div><strong>{count((a) => a.status === 'accepted')}</strong><span>수락</span></div>
            <div><strong>{count((a) => a.status === 'rejected')}</strong><span>거절</span></div>
          </div>
          <section className="admin-card">
            <div className="admin-card-head">
              <h2>최근 신청 ({shown.length})</h2>
              <div className="admin-tools">
                <div className="admin-periods">
                  {[['all', '전체'], ...Object.entries(APP_STATUS)].map(([k, label]) => (
                    <button key={k} type="button" className={status === k ? 'chip on' : 'chip'} onClick={() => setStatus(k)}>
                      {label}
                    </button>
                  ))}
                </div>
                <SearchBox value={q} onChange={setQ} placeholder="닉네임·레슨 번호·메시지 검색" />
                <button type="button" className="chip admin-tool" onClick={exportCsv} disabled={shown.length === 0}>CSV</button>
              </div>
            </div>
            {shown.length === 0 ? (
              <p className="muted">{apps.length ? '조건에 맞는 신청이 없어요.' : '아직 신청이 없어요.'}</p>
            ) : (
              <div className="table-wrap">
                <table className="admin-recent admin-stack apps">
                  <thead>
                    <tr><th>신청일</th><th>신청자</th><th>레슨</th><th>작성자</th><th>상태</th><th>메시지</th></tr>
                  </thead>
                  <tbody>
                    {shown.map((a) => (
                      <tr key={a.id}>
                        <td className="c-date">{fmtDateTime(a.createdAt)}</td>
                        <td className="c-nick">{displayName(a.applicantName)}</td>
                        <td className="c-lesson">
                          <a href={`/lesson/${a.lessonNo}`} target="_blank" rel="noreferrer">#{a.lessonNo}</a>{' '}
                          <ExchangeText teach={a.lessonTeach} learns={a.lessonLearns} />
                        </td>
                        <td className="c-owner">{displayName(a.ownerName)}</td>
                        <td className="c-status"><span className={`status s-${a.status}`}>{APP_STATUS[a.status] ?? a.status}</span></td>
                        <td className="c-msg">
                          <button type="button" className="admin-msg" onClick={() => setOpen(open === a.id ? null : a.id)}>
                            {open === a.id ? a.message : a.message.length > 40 ? a.message.slice(0, 40) + '…' : a.message}
                          </button>
                          {open === a.id && a.reply && <p className="admin-reply">답장: {a.reply}</p>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  )
}

function ExchangeText({ teach, learns }) {
  const t = teach ? categoryName(teach) : ''
  const l = (learns ?? []).map(categoryName).join(', ')
  return <span className="muted">{t && l ? `${t} ⇄ ${l}` : t || l}</span>
}
