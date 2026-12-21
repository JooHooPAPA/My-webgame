/* 게임별 기준 점수(par). 게임 목록이 바뀌면 이 표도 함께 갱신해요. */
export const PAR = {"whack":320,"balloon":380,"flap":70,"tap":160,"simon":150,"match":420,"math":260,"stroop":240,"stop":560,"catch":300,"dodge":450,"stack":260,"rhythm":800,"brick":700,"snake":150,"order":380,"odd":260,"run":420,"g2048":1400,"react":560,"slice":400,"cross":280,"cups":300,"rps":280,"seek":250,"flip":300,"ten":260,"jumpup":300,"orbit":300,"sort":350};
/* 점수 상한: 기준점 x 배수 (넘으면 거절). 기준점의 6배를 넘으면 '의심 기록'으로 표시만 해요. */
export const CAPX = {"g2048":50,"jumpup":30,"snake":25,"run":25,"cross":25};
export const CAP_DEFAULT = 15;
export const SUS = 6;
export const capOf = (g) => PAR[g] * (CAPX[g] || CAP_DEFAULT);
/* 오늘의 도전 게임: 날짜(한국 시간 YYYY-MM-DD)로 정해져서 모두 같은 게임이에요. 이틀 연속 같은 게임은 안 나와요. (게임 앱 쪽에도 같은 계산이 있어요) */
export const IDS = Object.keys(PAR).sort();
export const challengeOf = (day) => { const d = Math.floor(Date.parse(day + 'T00:00:00Z') / 864e5), n = IDS.length; return IDS[(d * 7 + Math.floor(d / n) * 11) % n]; };
/* AI 라이벌 이름은 사람이 쓸 수 없어요 */
export const RESERVED = ["번개토끼","곰돌이왕","슬라임킹","유령친구","로봇K","병아리","야옹이"];
