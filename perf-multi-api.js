import http from 'k6/http';
import { check, sleep } from 'k6';
import { scenario } from 'k6/execution'; // 取得 scenario.name

// ===============【登入設定 / 共同參數】================
// printedFirst：只在 DEBUG=1 時，對每支 API 印「第一筆回應」一次，避免刷版
const printedFirst = new Set();

// BASE_URL：後端 Stage 網域（可用 BASE_URL 覆寫）
//   調整時機：需要改到其他環境，如 dev / prod
const BASE_URL = __ENV.BASE_URL || 'https://yds-stage.beseye.com';

const LOGIN_PATH = '/api/config-service/user/login';
const LOGIN_BODY = {
	account: 'admin',
	password: 'dfe4dc5137c263addb7d3c846e6ba9da',
	sellerNumber: 'SC',
	smsCaptchaPass: true,
};

// REQ_TIMEOUT：單次請求逾時（預設 smoke 模式 30s，其它模式 5s）
//   拉高：當後端本身慢或某些 API 初始化需要較久
//   拉低：在壓測時及早中斷超時，以釐清瓶頸
const REQ_TIMEOUT =
	__ENV.REQ_TIMEOUT ||
	((__ENV.MODE || 'ac').toLowerCase() === 'smoke' ? '30s' : '5s');

// RETRIES：遇到「可重試」錯誤（timeout / 408 / 429 / 5xx）時的最大重試次數
//   拉高：環境偶發 5xx/逾時，想要更穩定（例如 2~3 次）
//   拉低/設 0：想觀察真實錯誤率（驗收、壓測）
const RETRIES = Number(__ENV.RETRIES || 2);

// DEBUG=1：每支 API 只印第一筆回應的片段，協助除錯（body 長度、JSON 格式等）
const DEBUG = __ENV.DEBUG === '1';

// ===============【模式（負載配置）】================
// 模式用途：快速切換到常見的負載設定（QPS / VUs / Duration / Executor）
// - smoke：QPS=1、VUs=1、30s；驗路徑/權限/回傳是否 OK（最常用於開發期）
// - baseline：QPS=10、VUs=10、60s；觀察單 API 小流量基線
// - ramp：ramping-arrival-rate；QPS 100→300 漸增，找破點
// - ac：驗收；每 API 都 QPS=300、VUs=100、60s（強壓）
const MODE = (__ENV.MODE || 'ac').toLowerCase();

const MODE_PRESETS = {
	smoke: {
		API_QPS: 1,
		MAX_VUS: 1,
		DURATION: '30s',
		EXECUTOR: 'constant-arrival-rate',
	},
	baseline: {
		API_QPS: 10,
		MAX_VUS: 10,
		DURATION: '60s',
		EXECUTOR: 'constant-arrival-rate',
	},
	ramp: {
		API_QPS: 300,
		MAX_VUS: 100,
		DURATION: '150s',
		EXECUTOR: 'ramping-arrival-rate',
	},
	ac: {
		API_QPS: 300,
		MAX_VUS: 100,
		DURATION: '60s',
		EXECUTOR: 'constant-arrival-rate',
	},
};

// 可用環境變數覆寫預設（進階使用者用）
// - API_QPS：每秒到達率
// - MAX_VUS：最大虛擬使用者；到達率越高、逾時越長，需要的 VUs 越多
// - DURATION：測試時長
// - EXECUTOR：執行器（constant-arrival-rate / ramping-arrival-rate）
const PRESET = MODE_PRESETS[MODE] || MODE_PRESETS.ac;
const API_QPS = Number(__ENV.API_QPS || PRESET.API_QPS);
const MAX_VUS = Number(__ENV.MAX_VUS || PRESET.MAX_VUS);
const DURATION = __ENV.DURATION || PRESET.DURATION;
const EXECUTOR = __ENV.EXECUTOR || PRESET.EXECUTOR;

// ramp 專用 stages（可用 RAMP_STAGES_JSON 覆寫）
//   調高 target：更高到達率
//   拉長 duration：每個階段停留更久
let RAMP_STAGES = [
	{ duration: '30s', target: 100 },
	{ duration: '30s', target: 150 },
	{ duration: '30s', target: 200 },
	{ duration: '30s', target: 250 },
	{ duration: '30s', target: 300 },
];
if (__ENV.RAMP_STAGES_JSON) {
	try {
		RAMP_STAGES = JSON.parse(__ENV.RAMP_STAGES_JSON);
	} catch {}
}

// ===============【API 定義與內建 payload】================
// 說明：這裡列出要測的 API 路徑、方法、以及每支 API 會輪流使用的 3 組 payload
// 用法：API_LIST 可用 key（下方物件的 key）、數字（清單序號）、或實際 path 來選擇要測的 API
const API_DEFS = {
	getStations: {
		path: '/api/operation-service/monitor/getStations',
		method: 'POST',
		payloads: [
			{ areaIds: [], keyword: '', sellerId: 73, current: 1, pageSize: 10 },
			{ areaIds: [], keyword: '新光', sellerId: 73, current: 1, pageSize: 10 },
			{
				areaIds: ['1003853'],
				keyword: '',
				sellerId: 73,
				current: 1,
				pageSize: 10,
			},
		],
	},
	getStationPage: {
		path: '/api/api-service/api/stationPage/getStationPage',
		method: 'POST',
		payloads: [
			{
				sellerNo: 'SC',
				areaId: 331,
				latitude: 25.105870870527987,
				longitude: 121.52376976426561,
				keyword: '',
				pageSize: 10,
				current: 1,
				sortMode: 0,
			},
			{
				sellerNo: 'SC',
				areaId: 331,
				latitude: 25.105870870527987,
				longitude: 121.52376976426561,
				keyword: '自助',
				pageSize: 10,
				current: 1,
				sortMode: 0,
			},
			{
				sellerNo: 'SC',
				areaId: 331,
				latitude: 25.105870870527987,
				longitude: 121.52376976426561,
				keyword: '',
				pageSize: 20,
				current: 1,
				sortMode: 0,
			},
		],
	},
	getSellerUtilization: {
		path: '/api/statistics-service/operationView/getSellerUtilization',
		method: 'POST',
		payloads: [
			{ sellerId: 73, timeSharing: 'TODAY' },
			{ sellerId: 73, timeSharing: 'MONTH' },
			{ sellerId: 73, timeSharing: 'ALL' },
		],
	},
	getSellerEquipmentServiceStatusRate: {
		path: '/api/statistics-service/operationView/getSellerEquipmentServiceStatusRate',
		method: 'POST',
		payloads: [
			{ sellerId: 73, timeSharing: 'TODAY' },
			{ sellerId: 73, timeSharing: 'MONTH' },
			{ sellerId: 73, timeSharing: 'ALL' },
		],
	},
	submitReportJob: {
		path: '/api/report-service/financialReconciliation/submitReportJob',
		method: 'POST',
		payloads: [
			{
				type: 'FINANCIAL_STATEMENT',
				requestParams: {
					reconciliationStatusList: null,
					invoiceModificationNotificationStatusList: null,
				},
				force: false,
			},
			{
				type: 'FINANCIAL_STATEMENT',
				requestParams: {
					reconciliationStatusList: null,
					invoiceModificationNotificationStatusList: null,
				},
				force: true,
			},
		],
	},
	getReportJob: {
		// 使用模板，runner 會用實際 jobId 取代 {jobId}
		pathTpl: '/api/report-service/financialReconciliation/reportJobs/{jobId}',
		method: 'GET',
		payloads: [{}], // GET 不需要 body，保留陣列以沿用輪詢邏輯
	},
};

// 提供「數字選單」的固定排序（1-based）
const API_ORDER = Object.keys(API_DEFS);

// ===============【選 API：API_LIST 支援 ALL / 名稱清單 / 數字清單 / 路徑】================
// 輸入範例：
// - ALL
// - getStations,getStationPage
// - 1,2（依 API_ORDER）
// - /api/operation-service/monitor/getStations（直接給 path）
// - /api/report-service/financialReconciliation/reportJobs/xxxx（實際 jobId 路徑也可）
function parseApiList(input) {
	if (!input || input.toLowerCase() === 'all') return [...API_ORDER];

	if (input.startsWith('/')) {
		const entry = Object.entries(API_DEFS).find(([_, def]) => {
			if (def.path && def.path === input) return true;
			if (def.pathTpl) {
				// 允許傳模板字串或實際 jobId 路徑
				if (def.pathTpl === input) return true;
				const re = new RegExp(
					'^' + def.pathTpl.replace('{jobId}', '[^/]+') + '$'
				);
				return re.test(input);
			}
			return false;
		});
		if (!entry) failAndList(`找不到對應路徑：${input}`);
		return [entry[0]];
	}

	const tokens = input
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	const result = [];

	for (const tk of tokens) {
		if (/^\d+$/.test(tk)) {
			const idx = Number(tk) - 1;
			if (idx < 0 || idx >= API_ORDER.length)
				failAndList(`索引超出範圍：${tk}`);
			result.push(API_ORDER[idx]);
			continue;
		}
		if (API_DEFS[tk]) {
			result.push(tk);
			continue;
		}
		failAndList(`無法識別的 API：${tk}`);
	}
	return result;
}

function failAndList(msg) {
	const list = API_ORDER.map(
		(k, i) => `${i + 1}) ${k}  ${API_DEFS[k].path || API_DEFS[k].pathTpl}`
	).join('\n');
	throw new Error(`${msg}\n可用 API：\n${list}`);
}

const SELECTED_APIS = parseApiList(__ENV.API_LIST || 'ALL');

// ===============【工具：淨化 scenario 名稱】================
function sanitizeName(name) {
	return 'api_' + name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

// ===============【HTTP（泛用 + 重試）】================
function doRequest(method, url, body, headers, tags) {
	let attempts = 0;
	while (true) {
		let res;
		if (method === 'GET') {
			res = http.get(url, {
				headers,
				timeout: REQ_TIMEOUT,
				responseType: 'text',
				tags,
			});
		} else {
			res = http.post(url, JSON.stringify(body || {}), {
				headers,
				timeout: REQ_TIMEOUT,
				responseType: 'text',
				tags,
			});
		}

		if (res.status < 400) return res;

		const transient =
			res.error === 'timeout' ||
			res.status === 408 ||
			res.status === 429 ||
			(res.status >= 500 && res.status <= 599);

		if (RETRIES > 0 && attempts < RETRIES && transient) {
			attempts += 1;
			sleep(0.05 * Math.pow(2, attempts) + Math.random() * 0.05); // 指數退避 + 抖動
			continue;
		}
		return res;
	}
}

// ===============【建 scenarios + thresholds（每 API 獨立度量）】================
// thresholds 只在 MODE=ac 或 baseline 套用：
//   - http_req_duration{api:X}：avg<300ms、p95<500ms
//   - http_req_failed{api:X}：error rate < 1%
// 若只想過路徑/權限，請用 MODE=smoke（不套門檻，避免誤判）
const SCENARIOS = {};
const SCENARIO_TO_API = {};
const THRESHOLDS = {};

function parseTimeoutSec(t) {
	const s = String(t).trim();
	if (s.endsWith('ms')) return Math.ceil(parseInt(s) / 1000);
	if (s.endsWith('s')) return parseInt(s);
	if (s.endsWith('m')) return parseInt(s) * 60;
	return 5;
}

const TIMEOUT_SEC = parseTimeoutSec(REQ_TIMEOUT);

// executor 執行模式
// - ramping-arrival-rate: 請求率隨時間漸進式增加/減少
// - constant-arrival-rate: 固定請求速率
// - per-vu-iterations: 每個 VU 執行固定次數
// - shared-iterations: 所有 VU 分攤固定次數

// startRate 初始請求速率 (reqs/timeUnit)
// 常見值：1、10、100...
// 調高 → 一開始就丟大量流量，容易打爆系統
// 調低 → 循序漸進，比較安全

// timeUnit 定義速率的單位
// 可用 '1s'（每秒）、'1m'（每分鐘）
// 一般建議用 '1s' 來控制 QPS

// preAllocatedVUs 預先分配的 VU 數量（保底的虛擬用戶）
// 調高 → 減少 VU 不夠的風險，但消耗更多 CPU/記憶體
// 調低 → 節省資源，但可能來不及產生新 VU 導致 request 延遲

// maxVUs 最大 VU 數量（上限）
// 調高 → 可承載更多並發，測到更高極限
// 調低 → 減少壓力，但可能無法達到目標 QPS

// stages 測試的分段定義 (漸進/收尾)
// 範例：
// [
//   { duration: '1m', target: 50 },  // 1 分鐘升到 50 QPS
//   { duration: '3m', target: 200 }, // 3 分鐘內跑到 200 QPS
//   { duration: '1m', target: 0 },   // 減壓收尾
// ]
// target 調高 → 增壓更快，容易打爆
// target 調低 → 比較安全，但耗時更長

// exec 指定要執行哪個 function
// 需對應程式碼內 export function runner() {...}

// gracefulStop 測試結束時，等待 VUs 最多 5 秒完成請求
// 調高 → 更保險，減少未完成請求被砍掉
// 調低 → 測試收尾更快，但可能強制中斷請求

// tags 標籤，用於報表/Grafana 過濾
// 可自訂，例如 {env: "stage", api: "getStations"}

for (const apiName of SELECTED_APIS) {
	const sname = sanitizeName(apiName);
	SCENARIO_TO_API[sname] = apiName;

	if (EXECUTOR === 'ramping-arrival-rate') {
		SCENARIOS[sname] = {
			executor: 'ramping-arrival-rate',
			startRate: RAMP_STAGES[0]?.target || 100,
			timeUnit: '1s',
			preAllocatedVUs: Math.max(
				MAX_VUS,
				Math.min(10, API_QPS * Math.max(1, Math.ceil(TIMEOUT_SEC / 2)))
			),
			maxVUs: Math.max(MAX_VUS, API_QPS * Math.max(1, TIMEOUT_SEC)),
			stages: RAMP_STAGES,
			exec: 'runner',
			gracefulStop: '5s',
			tags: { api: apiName },
		};
	} else {
		SCENARIOS[sname] = {
			executor: 'constant-arrival-rate',
			rate: API_QPS,
			timeUnit: '1s',
			duration: DURATION,
			preAllocatedVUs: Math.max(
				MAX_VUS,
				Math.min(10, API_QPS * Math.max(1, Math.ceil(TIMEOUT_SEC / 2)))
			),
			maxVUs: Math.max(MAX_VUS, API_QPS * Math.max(1, TIMEOUT_SEC)),
			exec: 'runner',
			gracefulStop: '5s',
			tags: { api: apiName },
		};
	}

	THRESHOLDS[`http_req_duration{api:${apiName}}`] = ['avg<300', 'p(95)<500'];
	THRESHOLDS[`http_req_failed{api:${apiName}}`] = ['rate<0.01'];
}

export const options = {
	scenarios: SCENARIOS,
	thresholds: MODE === 'ac' || MODE === 'baseline' ? THRESHOLDS : {},
};

// ===============【setup：登入 + 構建 jobId pool（如果需要）】================
// 流程：以 LOGIN_BODY 呼叫 LOGIN_PATH → 期待回 JSON { data: "<token or obj>" }
// 注意：Authorization header 會直接帶「純 token 字串」（不加 Bearer）
export function setup() {
	const res = http.post(BASE_URL + LOGIN_PATH, JSON.stringify(LOGIN_BODY), {
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json',
			'Accept-Language': 'zh-TW',
		},
		timeout: REQ_TIMEOUT,
		responseType: 'text',
		tags: { name: 'login' },
	});

	const ok = check(res, {
		'login HTTP 200': (r) => r.status === 200,
		'login got token': (r) => {
			try {
				return !!JSON.parse(r.body).data;
			} catch {
				return false;
			}
		},
	});

	if (!ok) throw new Error(`Login failed: ${res.status} ${res.body}`);

	const raw = JSON.parse(res.body).data;
	const token =
		typeof raw === 'string'
			? raw
			: raw?.token || raw?.accessToken || raw?.jwt || '';

	if (!token)
		throw new Error('Login succeeded but no usable token string in response');

	prepareJobPool(token);
	logPreset();
	return { token, jobIdPool };
}

function logPreset() {
	console.log(`Selected APIs: ${SELECTED_APIS.join(', ')}`);
	console.log(
		`MODE=${MODE} EXECUTOR=${EXECUTOR} QPS=${API_QPS} VUs=${MAX_VUS} DUR=${DURATION}`
	);
}

// 預先建立 jobId pool，供 getReportJob 使用
let jobIdPool = [];
function prepareJobPool(token) {
	// 只有在「測 getReportJob」或「FLOW=1」時才需要準備 pool
	const needPool = SELECTED_APIS.includes('getReportJob') || __ENV.FLOW === '1';
	if (!needPool) return;

	const size = Number(__ENV.JOB_POOL_SIZE || Math.max(10, API_QPS * 2));
	const headers = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
		'Accept-Language': 'zh-TW',
		Authorization: token, // 一定帶 token
	};

	for (let i = 0; i < size; i++) {
		const payload =
			API_DEFS.submitReportJob.payloads[
				i % API_DEFS.submitReportJob.payloads.length
			];
		const res = doRequest(
			'POST',
			BASE_URL + API_DEFS.submitReportJob.path,
			payload,
			headers,
			{ api: 'submitReportJob', name: 'submitReportJob_setup' }
		);

		try {
			const obj = JSON.parse(res.body || '{}');
			if (res.status === 200 && obj.jobId) {
				jobIdPool.push(obj.jobId);
			}
		} catch {}
	}
	console.log(`Prepared jobIdPool size=${jobIdPool.length}`);
}

// ===============【runner：依 scenario.name 執行】================
export function runner(data) {
	const sname = scenario.name;
	const apiName = SCENARIO_TO_API[sname];
	const def = API_DEFS[apiName];
	if (!def)
		throw new Error(`找不到 API 定義：scenario=${sname} api=${apiName}`);

	const idx = (__ITER || 0) % (def.payloads?.length || 1);
	const payload = def.payloads ? def.payloads[idx] : {};

	const headers = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
		'Accept-Language': 'zh-TW',
		Authorization: data.token, // 一定帶 token
	};

	// 可選：FLOW=1 時，進行一次 submit→get 的連貫測試（各自以對應 tags 記錄）
	if (__ENV.FLOW === '1' && def === API_DEFS.submitReportJob) {
		// 1) submit
		const submitRes = doRequest(
			'POST',
			BASE_URL + API_DEFS.submitReportJob.path,
			payload,
			headers,
			{ api: 'submitReportJob', name: 'submitReportJob_flow' }
		);

		const submitOk = check(submitRes, {
			'submitReportJob HTTP 200': (r) => r.status === 200,
			'submitReportJob has jobId': (r) => {
				try {
					return !!JSON.parse(r.body).jobId;
				} catch {
					return false;
				}
			},
		});

		let jobId = '';
		try {
			jobId = JSON.parse(submitRes.body).jobId || '';
		} catch {}

		// 2) get（帶 jobId）
		if (jobId) {
			const statusUrl = API_DEFS.getReportJob.pathTpl.replace('{jobId}', jobId);
			const getRes = doRequest('GET', BASE_URL + statusUrl, null, headers, {
				api: 'getReportJob',
				name: 'getReportJob_flow',
			});

			check(getRes, {
				'getReportJob HTTP 200': (r) => r.status === 200,
				'getReportJob has jobId': (r) => {
					try {
						return !!JSON.parse(r.body).jobId;
					} catch {
						return false;
					}
				},
			});

			if (DEBUG && !printedFirst.has('getReportJob_flow')) {
				printedFirst.add('getReportJob_flow');
				let snippet = '';
				try {
					snippet = (getRes.body || '').substring(0, 300);
				} catch {}
				console.log(
					`[DEBUG:getReportJob_flow] status=${getRes.status} len=${
						(getRes.body || '').length
					} bodyHead=${JSON.stringify(snippet)}`
				);
			}
		}

		sleep(0.001);
		return;
	}

	// 單支 API 正常流程
	let url = BASE_URL + (def.path || def.pathTpl);
	// 若為 getReportJob（有模板），從 pool 取 jobId
	if (def.pathTpl) {
		const pool = data.jobIdPool || jobIdPool;
		if (!pool || pool.length === 0) {
			// 沒 pool 就現做一筆，避免中斷
			const seed = API_DEFS.submitReportJob.payloads[0];
			const seedRes = doRequest(
				'POST',
				BASE_URL + API_DEFS.submitReportJob.path,
				seed,
				headers,
				{ api: 'submitReportJob', name: 'submitReportJob_seed' }
			);
			try {
				const obj = JSON.parse(seedRes.body || '{}');
				if (obj.jobId) pool.push(obj.jobId);
			} catch {}
		}
		const chosen =
			pool && pool.length ? pool[(Number(__ITER) || 0) % pool.length] : '';
		url = BASE_URL + def.pathTpl.replace('{jobId}', chosen);
	}

	const res = doRequest(def.method, url, payload, headers, {
		api: apiName,
		name: apiName,
	});

	const ok = check(res, {
		[`${apiName} HTTP 200`]: (r) => r.status === 200,
		// 對 submitReportJob：確認有 jobId
		...(apiName === 'submitReportJob'
			? {
					[`${apiName} has jobId`]: (r) => {
						try {
							return !!JSON.parse(r.body).jobId;
						} catch {
							return false;
						}
					},
			  }
			: {}),
		// 對 getReportJob：確認有 jobId 與 status 欄位（不限制值）
		...(apiName === 'getReportJob'
			? {
					[`${apiName} has jobId`]: (r) => {
						try {
							return !!JSON.parse(r.body).jobId;
						} catch {
							return false;
						}
					},
					[`${apiName} has status`]: (r) => {
						try {
							return typeof JSON.parse(r.body).status === 'string';
						} catch {
							return false;
						}
					},
			  }
			: {}),
	});

	if (DEBUG && !printedFirst.has(apiName)) {
		printedFirst.add(apiName);
		let snippet = '';
		try {
			snippet = (res.body || '').substring(0, 300);
		} catch {}
		console.log(
			`[DEBUG:${apiName}] status=${res.status} len=${
				(res.body || '').length
			} bodyHead=${JSON.stringify(snippet)}`
		);
	}

	sleep(0.001); // 微抖動，避免峰值同步

	if (!ok) {
		let extra = '';
		try {
			const obj = JSON.parse(res.body || '{}');
			if (obj && typeof obj === 'object') {
				extra = ` code=${obj.code ?? ''} msg=${JSON.stringify(
					obj.message ?? obj.msg ?? ''
				)}`;
			}
		} catch {}
		const rid =
			res.headers['x-request-id'] ||
			res.headers['x-correlation-id'] ||
			res.headers['trace-id'] ||
			'';
		const bodyHead = (res.body || '').substring(0, 500);
		console.warn(
			`[FAIL] ${apiName} url=${url} status=${res.status} len=${
				(res.body || '').length
			} rid=${rid}${extra} bodyHead=${JSON.stringify(bodyHead)}`
		);
	}
}

// ===============【handleSummary：自動列出本次實際跑的 API】================
// 會在測試結束時，對每支實際執行的 API 分別列出：
// - avg：平均延遲（ms）
// - p95：95 百分位延遲（ms）
// - error_rate：錯誤率（含 HTTP 非 2xx、或 code!=0 的情況）
export function handleSummary(data) {
	const apis = SELECTED_APIS;

	// ★ 門檻（baseline / ac 也是用這組；需要可改成讀環境變數）
	const TARGETS = {
		avgMs: 300, // avg < 300ms
		p95Ms: 500, // p95 < 500ms
		errRate: 0.01, // error_rate < 1%
	};

	function readValues(metricName) {
		const m = data.metrics[metricName];
		return m && m.values ? m.values : null;
	}
	function fmt(val, unit = '') {
		if (val == null || Number.isNaN(val)) return 'N/A';
		if (typeof val === 'number') {
			if (unit === 'ms') return `${Math.round(val)}ms`;
			if (unit === '%') return `${(val * 100).toFixed(2)}%`;
		}
		return String(val);
	}
	function gap(actual, target) {
		if (actual == null) return 'N/A';
		return `${Math.round(actual - target)}ms`;
	}
	function gapRate(actual, target) {
		if (actual == null) return 'N/A';
		return `${((actual - target) * 100).toFixed(2)}%`;
	}

	apis.forEach((api) => {
		const dur = readValues(`http_req_duration{api:${api}}`); // trend: avg / p(95) / ...
		const err = readValues(`http_req_failed{api:${api}}`); // rate: rate
		const reqs = readValues(`http_reqs{api:${api}}`); // counter: count

		const avg = dur ? dur.avg : null;
		const p95 = dur ? dur['p(95)'] : null;
		const errorRate = err ? err.rate : reqs ? 0 : null; // 沒有 err 但有 reqs → 當作 0

		// 判定 PASS/FAIL（若沒有樣本，標註 NO DATA）
		let passAvg = avg != null ? avg < TARGETS.avgMs : null;
		let passP95 = p95 != null ? p95 < TARGETS.p95Ms : null;
		let passErr = errorRate != null ? errorRate < TARGETS.errRate : null;

		let verdict;
		if (reqs && typeof reqs.count === 'number' && reqs.count > 0) {
			const allKnown = [passAvg, passP95, passErr].every((v) => v !== null);
			verdict = allKnown
				? passAvg && passP95 && passErr
					? 'PASS'
					: 'FAIL'
				: 'PARTIAL';
		} else {
			verdict = 'NO DATA';
		}

		// 額外友善提示
		const tips = [];
		if (!reqs || reqs.count === 0) tips.push('可能全 timeout 或請求未送達');

		console.log(
			`[RESULT] api=${api}` +
				` avg=${fmt(avg, 'ms')} (target<${TARGETS.avgMs}ms, gap=${gap(
					avg,
					TARGETS.avgMs
				)})` +
				` p95=${fmt(p95, 'ms')} (target<${TARGETS.p95Ms}ms, gap=${gap(
					p95,
					TARGETS.p95Ms
				)})` +
				` error_rate=${fmt(errorRate, '%')} (target<${fmt(
					TARGETS.errRate,
					'%'
				)}, gap=${gapRate(errorRate, TARGETS.errRate)})` +
				` | verdict=${verdict}` +
				(reqs && typeof reqs.count === 'number'
					? ` reqs=${reqs.count}`
					: ` reqs=N/A`)
		);

		if (tips.length) console.log(`[HINT] api=${api} -> ${tips.join('；')}`);
	});

	// 注意：若要輸出到資料夾（例如 ./reports），請先手動 mkdir -p ./reports
	return {
		'./reports/k6-summary.json': JSON.stringify(data, null, 2),
	};
}

// ===============【使用方式（速記）】================

// - 最簡單 Smoke：MODE=smoke API_LIST=ALL k6 run test/perf-multi-api.js
// - 指定 API：MODE=smoke API_LIST=getStations,getStationPage k6 run test/perf-multi-api.js
// - 指定數字索引：API_LIST=1,2
// - 調 QPS/VUs/DUR：API_QPS=50 MAX_VUS=50 DURATION=120s

// 1) 預設：分開單支測，並用 jobId pool 供 getReportJob 查詢
//    MODE=smoke API_LIST=submitReportJob,getReportJob k6 run k6-test/perf-multi-api.js
//
// 2) 只測 submitReportJob：
//    MODE=baseline API_LIST=submitReportJob k6 run k6-test/perf-multi-api.js
//
// 3) 只測 getReportJob（會在 setup 預先建立 jobId pool）：
//    MODE=baseline API_LIST=getReportJob k6 run k6-test/perf-multi-api.js
//
// 4) 連貫 end-to-end（同一次迭代 submit→get；仍保留分開 scenario 的模式不變）
//    FLOW=1 MODE=smoke API_LIST=submitReportJob k6 run k6-test/perf-multi-api.js
