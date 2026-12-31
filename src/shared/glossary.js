// Curated terms only: definitions are never generated. A report explains the
// few listed terms that actually appear in it, hardest and most repeated first.
import { isSupportedLanguage } from './languages.js'

// weight: how much an ordinary reader needs the explanation (1 low, 3 high).
// [weight, {language: [definition, ...names as written in reports]}]
const TERMS = [
  [
    3,
    {
      ko: [
        '메모리를 쌓아 데이터 전송 속도를 높인 고성능 메모리',
        'HBM',
        '고대역폭메모리',
        '고대역폭 메모리'
      ],
      en: [
        'Stacked memory with very fast data transfer',
        'HBM',
        'high-bandwidth memory',
        'high bandwidth memory'
      ],
      ja: ['メモリーを積層して転送速度を高めた高性能メモリー', 'HBM', '広帯域メモリー'],
      ar: ['ذاكرة مكدسة بسرعة نقل عالية', 'HBM']
    }
  ],
  [
    3,
    {
      ko: ['투입량 대비 정상 제품의 비율. 낮으면 원가가 오른다', '수율'],
      en: [
        'Share of output that is usable; a low yield raises unit cost',
        'production yield',
        'manufacturing yield',
        'yield rate',
        'yields'
      ],
      ja: ['投入量に対する良品の割合。低いと原価が上がる', '歩留まり'],
      ar: ['نسبة الإنتاج السليم؛ انخفاضها يرفع التكلفة', 'معدل العائد الإنتاجي']
    }
  ],
  [
    3,
    {
      ko: [
        '팔릴 값이 원가보다 낮아진 재고를 손실로 처리하는 것',
        '재고자산평가손실',
        '재고평가손실',
        '재고 평가손실'
      ],
      en: [
        'Loss booked when inventory is worth less than it cost',
        'inventory write-down',
        'inventory write-downs',
        'inventory valuation loss'
      ],
      ja: ['在庫の価値が原価を下回った分を損失にすること', '棚卸資産評価損', '在庫評価損'],
      ar: ['خسارة تُسجل عندما تقل قيمة المخزون عن تكلفته', 'شطب المخزون']
    }
  ],
  [
    2,
    {
      ko: ['설비 값을 사용 기간에 나눠 비용으로 처리한 것', '감가상각비', '감가상각'],
      en: ['Equipment cost spread over the years it is used', 'depreciation'],
      ja: ['設備の費用を使用期間に分けて計上したもの', '減価償却費', '減価償却'],
      ar: ['توزيع تكلفة المعدات على سنوات استخدامها', 'الإهلاك', 'الاستهلاك']
    }
  ],
  [
    2,
    {
      ko: ['생산 능력 중 실제로 돌린 비율', '가동률'],
      en: [
        'Share of production capacity actually used',
        'utilization rate',
        'capacity utilization',
        'utilization'
      ],
      ja: ['生産能力のうち実際に使った割合', '稼働率'],
      ar: ['نسبة الطاقة الإنتاجية المستخدمة فعليًا', 'معدل التشغيل']
    }
  ],
  [
    2,
    {
      ko: [
        '제품 하나를 파는 평균 가격',
        '평균판매단가',
        '평균 판매단가',
        '평균판매가격',
        'ASP',
        '판가'
      ],
      en: [
        'Average price at which one unit is sold',
        'average selling price',
        'average selling prices',
        'ASP'
      ],
      ja: ['製品1つの平均販売価格', '平均販売単価', '平均販売価格', 'ASP'],
      ar: ['متوسط سعر بيع الوحدة', 'متوسط سعر البيع']
    }
  ],
  [
    2,
    {
      ko: ['주문은 받았지만 아직 매출로 잡지 않은 금액', '수주잔고', '수주 잔고'],
      en: ['Orders received but not yet counted as revenue', 'backlog', 'order backlog'],
      ja: ['受注したがまだ売上に計上していない金額', '受注残高', '受注残'],
      ar: ['طلبات مستلمة لم تُسجل كإيرادات بعد', 'الطلبات المتراكمة']
    }
  ],
  [
    3,
    {
      ko: ['미래에 벌 돈이 줄어 자산 값을 낮춰 잡은 손실', '손상차손'],
      en: [
        'Loss booked when an asset is expected to earn less than its value',
        'impairment',
        'impairment loss'
      ],
      ja: ['将来の収益が減り、資産価値を引き下げた損失', '減損損失', '減損'],
      ar: [
        'خسارة عند انخفاض العائد المتوقع من الأصل عن قيمته',
        'خسارة انخفاض القيمة',
        'انخفاض القيمة'
      ]
    }
  ],
  [
    2,
    {
      ko: ['앞으로 나갈 비용을 미리 잡아둔 금액', '충당부채', '충당금'],
      en: ['Money set aside for costs expected later', 'provision', 'provisions'],
      ja: ['将来の費用に備えて先に計上した金額', '引当金'],
      ar: ['مبلغ مخصص لتكاليف متوقعة لاحقًا', 'المخصصات', 'مخصص']
    }
  ],
  [
    3,
    {
      ko: ['회사를 살 때 순자산 가치보다 더 낸 금액', '영업권'],
      en: ['Amount paid for a company above its net assets', 'goodwill'],
      ja: ['買収額のうち純資産を上回る部分', 'のれん'],
      ar: ['المبلغ المدفوع لشراء شركة فوق صافي أصولها', 'الشهرة']
    }
  ],
  [
    2,
    {
      ko: ['자회사까지 합친 실적 기준', '연결 기준', '연결기준', '연결재무제표'],
      en: ['Results including subsidiaries', 'consolidated'],
      ja: ['子会社を含めた業績の基準', '連結'],
      ar: ['نتائج تشمل الشركات التابعة', 'الموحدة']
    }
  ],
  [
    3,
    {
      ko: ['주식으로 바꿀 수 있는 회사채. 바꾸면 주식 수가 는다', '전환사채'],
      en: [
        'Bonds that can become shares, increasing the share count',
        'convertible bond',
        'convertible bonds',
        'convertible notes'
      ],
      ja: ['株式に転換できる社債。転換で株数が増える', '転換社債'],
      ar: ['سندات قابلة للتحويل إلى أسهم', 'سندات قابلة للتحويل']
    }
  ],
  [
    2,
    {
      ko: ['새 주식을 팔아 돈을 마련하는 것. 기존 지분은 줄어든다', '유상증자'],
      en: [
        'Selling new shares, which dilutes existing holders',
        'share offering',
        'equity offering'
      ],
      ja: ['新株を発行して資金を集めること。既存の持分は薄まる', '有償増資', '公募増資'],
      ar: ['بيع أسهم جديدة مما يخفف حصص الملاك', 'زيادة رأس المال']
    }
  ],
  [
    1,
    {
      ko: ['회사가 자기 주식을 사들이는 것', '자사주 매입', '자기주식 취득'],
      en: ['A company buying its own shares', 'share repurchase', 'share repurchases', 'buyback'],
      ja: ['会社が自社の株を買うこと', '自社株買い'],
      ar: ['شراء الشركة لأسهمها', 'إعادة شراء الأسهم']
    }
  ],
  [
    2,
    {
      ko: ['설비나 건물에 쓰는 큰 투자', '설비투자', 'CAPEX', '자본적 지출'],
      en: [
        'Major spending on plants and equipment',
        'capital expenditure',
        'capital expenditures',
        'capex'
      ],
      ja: ['設備や建物への大きな投資', '設備投資', 'CAPEX'],
      ar: ['إنفاق كبير على المصانع والمعدات', 'النفقات الرأسمالية']
    }
  ],
  [
    2,
    {
      ko: ['영업으로 번 현금에서 설비투자를 뺀 돈', '잉여현금흐름', 'FCF'],
      en: ['Operating cash left after capital spending', 'free cash flow'],
      ja: ['営業で得た現金から設備投資を引いたもの', 'フリーキャッシュフロー', 'FCF'],
      ar: ['النقد التشغيلي بعد الإنفاق الرأسمالي', 'التدفق النقدي الحر']
    }
  ],
  [
    2,
    {
      ko: ['매출에서 제품을 만든 비용만 뺀 이익', '매출총이익률', '매출총이익'],
      en: ['Revenue minus the direct cost of products', 'gross margin', 'gross profit'],
      ja: ['売上から製造原価だけを引いた利益', '売上総利益率', '売上総利益', '粗利'],
      ar: ['الإيرادات ناقص التكلفة المباشرة', 'هامش الربح الإجمالي', 'إجمالي الربح']
    }
  ],
  [
    1,
    {
      ko: ['매출 100원에서 영업이익으로 남은 비율', '영업이익률'],
      en: ['Share of revenue left as operating income', 'operating margin'],
      ja: ['売上のうち営業利益として残る割合', '営業利益率'],
      ar: ['نسبة ما يتبقى من الإيرادات كربح تشغيلي', 'هامش التشغيل', 'هامش الربح التشغيلي']
    }
  ],
  [
    1,
    {
      ko: ['판매와 회사 운영에 쓴 비용', '판매비와관리비', '판매관리비', '판관비'],
      en: [
        'Cost of selling and running the business',
        'SG&A',
        'selling, general and administrative'
      ],
      ja: ['販売と会社運営にかかる費用', '販売費及び一般管理費', '販管費'],
      ar: ['تكاليف البيع والإدارة', 'المصاريف البيعية والإدارية']
    }
  ],
  [
    2,
    {
      ko: ['미리 정한 값에 사고파는 계약으로 가격·환율 변동에 대비하는 것', '헤지', '위험회피'],
      en: [
        'Contracts that reduce exposure to price or currency moves',
        'hedging',
        'hedge',
        'hedges'
      ],
      ja: ['価格や為替の変動に備える取引', 'ヘッジ'],
      ar: ['عقود تقلل أثر تقلب الأسعار أو العملات', 'التحوط']
    }
  ],
  [
    2,
    {
      ko: ['물건을 받기 전에 미리 받은 돈', '선수금', '계약부채'],
      en: ['Money received before delivery', 'contract liabilities', 'deferred revenue'],
      ja: ['納品前に受け取った代金', '契約負債', '前受金'],
      ar: ['أموال مستلمة قبل التسليم', 'الإيرادات المؤجلة']
    }
  ],
  [
    2,
    {
      ko: ['다른 회사의 설계대로 반도체를 대신 만들어주는 사업', '파운드리'],
      en: ['Making chips designed by other companies', 'foundry'],
      ja: ['他社が設計した半導体を受託生産する事業', 'ファウンドリー', 'ファウンドリ'],
      ar: ['تصنيع رقائق من تصميم شركات أخرى', 'المسابك']
    }
  ],
  [
    2,
    {
      ko: ['한 번만 생기고 되풀이되지 않는 비용이나 이익', '일회성'],
      en: ['A cost or gain not expected to repeat', 'one-time', 'non-recurring'],
      ja: ['繰り返し発生しない費用や利益', '一時的な費用', '一過性'],
      ar: ['تكلفة أو ربح لا يُتوقع تكراره', 'لمرة واحدة']
    }
  ],
  [
    2,
    {
      ko: ['고객사가 재고를 줄이려고 주문을 미루는 것', '재고 조정', '재고조정'],
      en: [
        'Customers ordering less to reduce their stock',
        'inventory correction',
        'destocking',
        'inventory adjustment'
      ],
      ja: ['顧客が在庫を減らすため注文を控えること', '在庫調整'],
      ar: ['تقليل العملاء طلباتهم لخفض المخزون', 'تصحيح المخزون']
    }
  ],
  [
    2,
    {
      ko: ['소수 고객에게 매출이 몰린 상태', '고객 집중', '고객집중'],
      en: ['Heavy reliance on a few customers', 'customer concentration'],
      ja: ['少数の顧客に売上が集中していること', '顧客集中'],
      ar: ['الاعتماد الكبير على عدد قليل من العملاء', 'تركز العملاء']
    }
  ]
]

const K1 = 1.2
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Pick the top terms that occur in this report. With a single short document
 * there is no useful IDF, so BM25's saturating term frequency is multiplied by
 * the curated weight. Longer names are matched first and consumed, so that a
 * short name inside a longer one is not counted twice.
 */
export function selectGlossary(text, locale, limit = 4) {
  if (typeof text !== 'string' || !isSupportedLanguage(locale) || limit < 1) return []
  let rest = text.normalize('NFKC')
  const names = TERMS.flatMap(([weight, byLang], index) => {
    const [definition, ...aliases] = byLang[locale] || []
    return aliases.map((name) => ({ index, weight, definition, name }))
  }).sort((a, b) => b.name.length - a.name.length)
  const found = new Map()
  for (const { index, weight, definition, name } of names) {
    // Latin names need word boundaries. Korean and Japanese attach particles.
    const latin = /^[\x20-\x7e]+$/.test(name)
    const pattern = new RegExp(
      latin ? `(?<![A-Za-z0-9])${escapeRegex(name)}(?![A-Za-z0-9])` : escapeRegex(name),
      'giu'
    )
    let count = 0,
      first = -1
    rest = rest.replace(pattern, (match, offset) => {
      count++
      if (first < 0) first = offset
      return '\u0000'.repeat(match.length)
    })
    if (!count) continue
    const entry = found.get(index) || { term: name, definition, weight, count: 0, first }
    entry.count += count
    if (first < entry.first) Object.assign(entry, { first, term: name })
    found.set(index, entry)
  }
  return [...found.values()]
    .map((e) => ({ ...e, score: (e.weight * e.count * (K1 + 1)) / (e.count + K1) }))
    .sort((a, b) => b.score - a.score || a.first - b.first)
    .slice(0, limit)
    .map(({ term, definition }) => ({ term, definition }))
}

export function reportText({ narrative, comparison, webContext }) {
  const i = narrative?.insight
  const changes = new Map((comparison?.changes || []).map((c) => [c.id, c]))
  return [
    narrative?.title,
    narrative?.summary,
    narrative?.view?.comment,
    narrative?.view?.unverified,
    narrative?.view?.revision,
    ...(i?.drivers || []).flatMap((d) => [d.headline, d.body]),
    ...(i?.wording || []).flatMap((w) => [
      w.meaning,
      changes.get(w.changeId)?.before,
      changes.get(w.changeId)?.after
    ]),
    ...(i?.breakers || []).flatMap((b) => [b.condition, b.why]),
    ...(webContext?.news || []).flatMap((n) => [n.headline, n.summary]),
    ...(webContext?.peers || []).map((p) => p.reason)
  ]
    .filter(Boolean)
    .join('\n')
}
