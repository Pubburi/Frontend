import { useEffect, useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { api, ApiClientError } from '../services/api'
import { comparisonUrl, parseComparison } from '../comparison'
import { useComparison } from '../state/comparison'
import { publicSourceLink } from '../publicProductFeatures'
import { money } from '../utils/format'
import type { Product, ProductFeatures } from '../types'
import { opensInSameTab, type ComparisonDetailOrigin } from './CatalogPages'

function Tags({ values }: { values: string[] | null }) {
  if (values === null) return <span className="muted">미확인</span>
  if (!values.length) return <span className="muted">등록된 태그 없음</span>
  return <ul className="product-feature-tags">{values.map((tag, index) => <li key={index}>{tag}</li>)}</ul>
}
const numeric = (value: number | null | undefined, unit: string) =>
  value == null || !Number.isFinite(value) ? '미확인' : `${unit === '원' ? money(value) : unit === '%' ? String(value) : value.toLocaleString('ko-KR')}${unit}`

export function ComparePage({ comparisonReturn }: { comparisonReturn: ComparisonDetailOrigin | null }) {
  const [search, setSearch] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const catalogFrom = location.state?.catalogCompareFrom
  const browseUrl = typeof catalogFrom === 'string' && /^\/products(?:[?#]|$)/.test(catalogFrom) ? catalogFrom : '/products'
  const { ids, error } = parseComparison(search)
  const heading = useRef<HTMLHeadingElement>(null)
  const comparisonTable = useRef<HTMLDivElement>(null)
  const restored = useRef<ComparisonDetailOrigin | null>(null)
  const replace = useComparison((state) => state.replace)
  useEffect(() => { if (!error) replace(ids) }, [search.toString(), error, replace])
  const products = useQueries({ queries: ids.map((id) => ({
    queryKey: ['comparison', 'product', id],
    queryFn: async (): Promise<Product> => {
      const data = await api.product(id)
      if (data?.id !== id) throw new Error('현재 상품의 정보를 확인하지 못했습니다.')
      return data
    },
  })) })
  const features = useQueries({ queries: ids.map((id, index) => ({
    queryKey: ['comparison', 'features', id],
    queryFn: async (): Promise<ProductFeatures> => {
      const data = await api.productFeatures(id)
      if (data?.productId !== id) throw new Error('현재 상품의 특성을 확인하지 못했습니다.')
      return data
    },
    enabled: products[index].isSuccess && !products[index].isFetching && !products[index].isPaused,
  })) })
  const returnedProduct = comparisonReturn && products[ids.indexOf(comparisonReturn.productId)]
  const returnReady = returnedProduct?.isSuccess && returnedProduct.fetchStatus === 'idle'
  useLayoutEffect(() => {
    const region = comparisonTable.current
    if (!region || !comparisonReturn || restored.current === comparisonReturn) return
    const discard = () => { restored.current = comparisonReturn }
    const interactions = ['keydown', 'pointerdown', 'wheel']
    for (const event of interactions) window.addEventListener(event, discard, { capture: true, once: true, passive: true })
    const frame = returnReady ? requestAnimationFrame(() => {
      if (restored.current === comparisonReturn) return
      discard()
      const target = region.querySelector<HTMLAnchorElement>(`thead th[data-product-id="${comparisonReturn.productId}"] h2 a`)
      const active = document.activeElement
      if (!target || (active !== document.body && active !== target)) return
      region.scrollLeft = comparisonReturn.scrollLeft
      const { left: tableLeft, right: tableRight } = region.getBoundingClientRect()
      const stickyColumn = Number.parseFloat(getComputedStyle(region).scrollPaddingInlineStart) || 0
      const { left, right } = target.getBoundingClientRect()
      if (left < tableLeft + stickyColumn || right > tableRight)
        target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      if (comparisonReturn.keyboard && active !== target) target.focus({ preventScroll: true })
      const { top, height } = target.getBoundingClientRect()
      const inset = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
      if (comparisonReturn.top >= inset && comparisonReturn.top + height <= innerHeight)
        window.scrollBy({ top: top - comparisonReturn.top, behavior: 'instant' })
      else target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    }) : null
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      for (const event of interactions) window.removeEventListener(event, discard, true)
    }
  }, [comparisonReturn, returnReady])
  function openDetail(event: MouseEvent<HTMLAnchorElement>, productId: number) {
    if (!opensInSameTab(event) || !comparisonTable.current) return
    event.preventDefault()
    navigate(`/products/${productId}`, { state: { comparisonDetailFrom: {
      key: location.key, url: location.pathname + location.search + location.hash, productId,
      top: event.currentTarget.getBoundingClientRect().top,
      keyboard: event.detail === 0 && document.activeElement === event.currentTarget,
      scrollLeft: comparisonTable.current.scrollLeft,
    } satisfies ComparisonDetailOrigin } })
  }
  function select(next: number[], event: MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0 && document.activeElement === event.currentTarget) heading.current?.focus({ preventScroll: true })
    // The committed URL alone owns the shared selection, including a cancelled transition.
    setSearch(new URLSearchParams(comparisonUrl(next).split('?')[1] ?? ''), { state: location.state })
  }
  function syncSelectionBeforeBrowse(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        !/^\/compare\/?$/.test(window.location.pathname)) return
    // History can already contain the edit while React is still displaying the previous comparison.
    const current = parseComparison(new URLSearchParams(window.location.search))
    if (!current.error) replace(current.ids)
  }
  function productValue(index: number, render: (product: Product) => ReactNode) {
    const query = products[index]
    if (query.isPaused) return <span className="muted">연결을 기다리는 중</span>
    if (query.isPending || query.isFetching) return <span className="muted">불러오는 중</span>
    if (query.isError) return <span className="muted">확인할 수 없음</span>
    return render(query.data)
  }
  function featureValue(index: number, render: (value: ProductFeatures) => ReactNode) {
    if (!products[index].isSuccess || products[index].isFetching || products[index].isPaused) return <span className="muted">상품 정보 확인 후 조회</span>
    const query = features[index]
    if (query.isPaused) return <span className="muted">연결을 기다리는 중</span>
    if (query.isPending || query.isFetching) return <span className="muted">불러오는 중</span>
    if (query.isError) return <span className="muted">확인할 수 없음</span>
    return render(query.data)
  }
  const rows: { key: string; label: string; render: (index: number) => ReactNode }[] = [
    { key: 'price', label: '가격', render: (i) => productValue(i, (p) => numeric(p.price, '원')) },
    { key: 'abv', label: '도수', render: (i) => productValue(i, (p) => numeric(p.abv, '%')) },
    { key: 'type', label: '주종', render: (i) => productValue(i, (p) => p.type) },
    { key: 'feature-state', label: '특성 조회', render: (i) => {
      if (!products[i].isSuccess || products[i].isFetching || products[i].isPaused) return '상품 정보 확인 후 조회'
      const query = features[i]
      if (query.isPaused) return <span role="status">연결을 기다리는 중입니다.</span>
      if (query.isPending || query.isFetching) return <span role="status">상품 특성을 불러오는 중입니다.</span>
      if (query.isError) return <div role="status"><p>상품 특성을 불러오지 못했습니다.</p><button className="btn btn-outline-dark btn-sm" onClick={() => query.refetch()}>특성 다시 불러오기</button></div>
      return '조회 완료'
    } },
    { key: 'volume', label: '용량', render: (i) => featureValue(i, (f) => numeric(f.volumeMl, ' mL')) },
    { key: 'taste', label: '맛', render: (i) => featureValue(i, (f) => <Tags values={f.tasteTags} />) },
    { key: 'aroma', label: '향', render: (i) => featureValue(i, (f) => <Tags values={f.aromaTags} />) },
    { key: 'source', label: '특성 출처', render: (i) => featureValue(i, (f) => {
      const link = publicSourceLink(f.sourceUrl)
      return <><span>{f.sourceName ?? '미확인'}</span>{link && <a href={link} target="_blank" rel="noopener noreferrer">출처 보기 (새 창)</a>}{f.sourceNote && <p>{f.sourceNote}</p>}</>
    }) },
  ]
  return <section className="view comparison-view catalog-compare">
    <div className="shop-intro compact-intro">
      <div><h1 tabIndex={-1} ref={heading}>상품 비교</h1><p>선택한 상품의 가격과 확인된 특성을 나란히 살펴보세요.</p></div>
    </div>
    <div className="button-row comparison-actions">
      <Link className="btn btn-dark" to={browseUrl} onClick={syncSelectionBeforeBrowse}>상품 더 고르기</Link>
      {(ids.length > 0 || error) && <button className="text-button" onClick={(event) => select([], event)}>비교 전체 해제</button>}
    </div>
    {error ? <div className="state-panel" role="alert"><h2>비교 상품 주소를 확인해 주세요</h2><p>{error} 선택을 해제한 뒤 상품을 다시 골라 주세요.</p></div> : !ids.length ?
      <div className="state-panel" role="status"><h2>비교할 상품을 골라 주세요</h2><p>목록이나 상세에서 비교 선택을 누르면 이 화면에서 함께 볼 수 있습니다. 선택은 이 창에서 유지되며 비교 주소로 다시 열 수 있습니다.</p></div> : <>
        <p className="muted catalog-compare-hint" id="comparison-scroll-hint">좌우로 이동해 상품을 비교할 수 있어요.</p>
        <div className="comparison-scroll" ref={comparisonTable} role="region" aria-label="상품 비교 표" aria-describedby="comparison-scroll-hint" tabIndex={0}>
          <table className="comparison-table" style={{ minWidth: 84 + ids.length * 192 }}>
            <caption>선택한 {ids.length}개 상품의 현재 가격·도수·주종과 확인된 특성 비교</caption>
            <thead><tr><th scope="col">비교 항목</th>{ids.map((id, index) => {
              const query = products[index]
              return <th scope="col" key={id} data-product-id={id}>
                <h2>{productValue(index, (p) => <Link to={`/products/${id}`} onClick={(event) => openDetail(event, id)}>{p.name}</Link>)}</h2>
                <button className="text-button" aria-label={`상품 ${id} 비교 해제`} onClick={(event) => select(ids.filter((value) => value !== id), event)}>비교 해제</button>
                {query.isPaused ? <p role="status">연결을 기다리는 중입니다.</p> : (query.isPending || query.isFetching) ? <p role="status">상품 {id} 정보를 불러오는 중입니다.</p> : query.isError ? <div role="status"><p>{query.error instanceof ApiClientError && query.error.status === 404 ? '상품을 찾을 수 없습니다.' : '상품을 불러오지 못했습니다.'}</p><button className="btn btn-outline-dark btn-sm" onClick={() => query.refetch()}>상품 다시 불러오기</button></div> : null}
              </th>
            })}</tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key}><th scope="row">{row.label}</th>{ids.map((id, index) => <td key={id} data-product-id={id} data-field={row.key}>{row.render(index)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </>}
  </section>
}
