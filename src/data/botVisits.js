// 봇(자동 수집 프로그램) 판별. 접속 기록을 남길 때(services/analytics.js)와
// 관리자 화면에서 이미 쌓인 기록을 집계할 때(pages/AdminPage.jsx) 같은 기준을 씁니다.

// 이름으로 알 수 있는 검색 로봇·수집기·자동화 도구
export const BOT_UA_RE =
  /bot|crawl|spider|slurp|scrap|headless|phantom|puppeteer|playwright|selenium|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|preview|facebookexternalhit|meta-external|embedly|whatsapp|telegram|kakaotalk-scrap|yeti|daum(oa)?-?bot|googleother|google-[a-z]|mediapartners|apis-google|feedfetcher|chatgpt-user|claude-user|perplexity-user|cohere-ai|playstore|ia_archiver|archive\.org|python|curl|wget|httpclient|okhttp|go-http|java\//i

// 서버에서 돌아가는 브라우저의 시간대. 사람이 쓰는 기기는 Asia/Seoul 같은 지역 시간대를 씁니다.
export const SERVER_TZ_RE = /^(UTC|UCT|GMT|Universal|Zulu|Etc\/(UTC|UCT|GMT|Universal|Zulu|Greenwich|GMT[+-]?0?))$/i

// 한 방문자 번호가 하루에 이만큼 넘게 화면을 보면 사람이 아닙니다.
const HEAVY_PAGEVIEWS = 150
// 사이트맵 훑기: 같은 날 같은 종류의 기기에서 이만큼 넘게, 거의 다 서로 다른 레슨으로 들어온 경우
const SWEEP_MIN = 100
const SWEEP_DISTINCT = 0.95

const dayOf = (t) => new Date(t).toLocaleDateString('sv-SE')
const isBotRecord = (v) => SERVER_TZ_RE.test(v.tz || '') || Boolean(v.ua && BOT_UA_RE.test(v.ua))

// 접속 기록을 사람 / 봇으로 나눕니다. 세션 단위로 판단해서 봇 세션의 기록은 모두 뺍니다.
//   1) 기록 자체에 봇 표시가 있음: 서버 시간대, 봇 이름이 든 브라우저 원문
//   2) 한 방문자 번호가 하루에 HEAVY_PAGEVIEWS 넘게 화면을 봄
//   3) 사이트맵을 훑고 간 수집 봇: 같은 날, 같은 종류의 기기(기기·운영체제·브라우저)에서
//      "처음 온 방문자가 다른 사이트를 거치지 않고 레슨 한 화면만 보고 나간 방문"이 SWEEP_MIN 건 이상이고
//      그 레슨이 거의 다(SWEEP_DISTINCT) 서로 다름. 사람은 인기 있는 몇몇 레슨에 몰립니다.
//      시간대와 언어는 묶는 기준에 넣지 않습니다. 2026-12-16~18 에 온 수집 봇은 요청마다
//      미국 시간대를 바꿔 가며 왔고(리눅스 PC 크롬, 2,600여 건), 시간대로 나누면 작은 묶음은 빠져나갔습니다.
export function splitBotVisits(visits) {
  const bySid = new Map()
  const perVidDay = new Map()
  for (const v of visits) {
    const list = bySid.get(v.sid)
    if (list) list.push(v)
    else bySid.set(v.sid, [v])
    const k = `${v.vid}|${dayOf(v.t)}`
    perVidDay.set(k, (perVidDay.get(k) ?? 0) + 1)
  }

  const botSids = new Set()
  const sweeps = new Map()
  for (const [sid, list] of bySid) {
    if (list.some((v) => isBotRecord(v) || perVidDay.get(`${v.vid}|${dayOf(v.t)}`) > HEAVY_PAGEVIEWS)) {
      botSids.add(sid)
      continue
    }
    const v = list[0]
    if (list.length !== 1 || !v.newVisitor || v.signedIn || v.uid || v.ref || v.source || v.app) continue
    if (!/^\/lesson\/\d+$/.test(v.path || '')) continue
    const k = [dayOf(v.t), v.device, v.os, v.browser].join('|')
    const group = sweeps.get(k)
    if (group) group.push(v)
    else sweeps.set(k, [v])
  }
  for (const group of sweeps.values()) {
    if (group.length < SWEEP_MIN) continue
    if (new Set(group.map((v) => v.path)).size / group.length < SWEEP_DISTINCT) continue
    for (const v of group) botSids.add(v.sid)
  }

  const kept = visits.filter((v) => !botSids.has(v.sid))
  return { kept, botSessions: botSids.size, botPageviews: visits.length - kept.length }
}
