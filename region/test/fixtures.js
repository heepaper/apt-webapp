// 공공데이터포털 응답 모양(상세 자료 RTMSDataSvcAptTradeDev 기준 필드)을 흉내 낸 가짜 XML
export function item(o) {
  const base = {
    sggCd: '11680', umdCd: '10300', umdNm: '개포동', aptNm: '테스트아파트', jibun: '12', excluUseAr: '84.97',
    dealYear: '2026', dealMonth: '11', dealDay: '3', dealAmount: '235,000', floor: '12', buildYear: '2018',
    aptSeq: '11680-1234', cdealType: ' ', cdealDay: ' ', dealingGbn: '중개거래', estateAgentSggNm: '서울 강남구',
    rgstDate: ' ', aptDong: ' ', slerGbn: '개인', buyerGbn: '개인', landLeaseholdGbn: 'N',
  };
  return { ...base, ...o };
}

export function tradeXml(items, { totalCount = items.length, pageNo = 1, numOfRows = 1000 } = {}) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const body = items.map((it) => `<item>${Object.entries(it).filter(([, v]) => v !== undefined).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('')}</item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><response><header><resultCode>000</resultCode><resultMsg>OK</resultMsg></header>`
    + `<body><items>${body}</items><numOfRows>${numOfRows}</numOfRows><pageNo>${pageNo}</pageNo><totalCount>${totalCount}</totalCount></body></response>`;
}

export function gatewayError(reason, msg, err = 'ERROR') {
  return `<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>${err}</errMsg><returnAuthMsg>${msg}</returnAuthMsg><returnReasonCode>${reason}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;
}

export function fakeKv() {
  const store = new Map(); const opts = new Map();
  return {
    store, opts,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v, o) { store.set(k, v); opts.set(k, o); },
  };
}
