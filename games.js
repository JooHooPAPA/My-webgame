/* 게임별 기준 점수(par). 게임 목록이 바뀌면 이 표도 함께 갱신해요. */
export const PAR = {"whack":320,"balloon":380,"flap":70,"tap":160,"simon":150,"match":420,"math":260,"stroop":240,"stop":560,"catch":300,"dodge":450,"stack":260,"rhythm":800,"brick":700,"snake":150,"order":380,"odd":260,"run":420,"g2048":1400,"react":560,"slice":400,"cross":280,"cups":300,"rps":280,"seek":250,"flip":300,"ten":260,"jumpup":300,"orbit":300,"sort":350,"candy":3000,"memo":450,"fish":500,"block":400};
/* 게임 이름표: 카카오톡 미리보기 문구에 써요 (게임 목록이 바뀌면 함께 갱신해요) */
export const NAMES = {"whack":"두더지 잡기","balloon":"풍선 팡","flap":"팔랑팔랑","tap":"연타왕","simon":"따라해","match":"짝꿍 찾기","math":"번개 계산","stroop":"색깔 헷갈려","stop":"딱! 멈춰","catch":"별 받기","dodge":"운석 피해요","stack":"와르르 탑","rhythm":"콩콩 리듬","brick":"뿅뿅 벽돌깨기","snake":"꼬물꼬물","order":"번호 찾기","odd":"색깔 탐정","run":"와다다 달리기","g2048":"말랑 2048","react":"번개 반응","slice":"쓱싹 과일 베기","cross":"깡총 길건너기","cups":"컵 속 공 찾기","rps":"이겨라 가위바위보","seek":"숨은 친구 찾기","flip":"뒤집어 달리기","ten":"10 만들기","jumpup":"콩콩 오르기","orbit":"뱅글뱅글 피하기","sort":"척척 분류","candy":"뿅뿅 캔디","memo":"깜빡 기억","fish":"월척 낚시","block":"쏙쏙 블록"};
/* 점수 상한: 기준점 x 배수 (넘으면 거절). 기준점의 6배를 넘으면 '의심 기록'으로 표시만 해요. */
export const CAPX = {"g2048":50,"jumpup":30,"snake":25,"run":25,"cross":25,"block":50};
export const CAP_DEFAULT = 15;
export const SUS = 6;
export const capOf = (g) => PAR[g] * (CAPX[g] || CAP_DEFAULT);
/* 오늘의 도전 게임: 날짜(한국 시간 YYYY-MM-DD)로 정해져서 모두 같은 게임이에요. 이틀 연속 같은 게임은 안 나와요. (게임 앱 쪽에도 같은 계산이 있어요) */
export const IDS = Object.keys(PAR).sort();
export const challengeOf = (day) => { const d = Math.floor(Date.parse(day + 'T00:00:00Z') / 864e5), n = IDS.length; return IDS[(d * 7 + Math.floor(d / n) * 11) % n]; };
/* AI 라이벌 이름은 사람이 쓸 수 없어요 */
export const RESERVED = ["번개토끼","곰돌이왕","슬라임킹","유령친구","로봇K","병아리","야옹이"];
