import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiClientError } from '../services/api'
import { categories } from '../catalog'
import { useSession } from '../queries'
import { useUi } from '../state/ui'
import { adminPrivacy } from '../state/authReadPrivacy'
import { Confirm, Empty, Loading, Pagination } from '../components/ui'
import { OrderLines, orderMoney } from '../components/OrderLines'
import { ProductFeatureEditor } from '../components/ProductFeatureEditor'
import { featureSaveKey } from '../productFeatures'
import { publishAdminDeletion, reconcileDeletedEditor, subscribeAdminDeletion, type EditorDraft } from '../adminEditor'
import { focusAdminEdit, type AdminEditFocusIntent } from '../adminEditFocus'
import { money, orderType } from '../utils/format'
import { validAccountName } from '../settings'
import type { Market, Order, Page, Product, Review, User } from '../types'
import './account-admin.css'

export const adminTabs = [
  'products',
  'markets',
  'orders',
  'comments',
  'users',
] as const
type Tab = (typeof adminTabs)[number]
type Item = Product | Market | Order | Review | User
const labels: Record<Tab, string> = {
  products: '상품',
  markets: '매장',
  orders: '주문',
  comments: '댓글',
  users: '회원',
}
export async function fetchAdminPage(
  tab: Tab,
  page: number,
): Promise<Page<Item>> {
  const params = { page, size: 20 }
  if (tab === 'products')
    return api.products({ ...params, type: '', q: '', sort: 'popular' })
  if (tab === 'markets') return api.markets(params)
  if (tab === 'orders') return api.adminOrders(params)
  if (tab === 'comments') return api.adminComments(params)
  return api.adminUsers(params)
}
export default function AdminPage() {
  const [search, setSearch] = useSearchParams()
  const tab = adminTabs.includes(search.get('tab') as Tab)
    ? (search.get('tab') as Tab)
    : 'products'
  const page = Math.max(1, Number.parseInt(search.get('page') || '1', 10) || 1)
  return (
    <section className="view admin-layout admin-redesign">
      <header className="admin-intro">
        <p className="section-kicker">주점부리 운영</p>
        <h1>관리자 센터</h1>
        <p>상품, 매장, 주문과 회원 데이터를 한 곳에서 관리합니다.</p>
      </header>
      <div className="admin-workspace">
        <nav className="admin-tabs" aria-label="관리 메뉴">
          {adminTabs.map((key) => (
            <button
              key={key}
              type="button"
              className={key === tab ? 'active' : ''}
              aria-current={key === tab ? 'page' : undefined}
              onClick={() => setSearch({ tab: key, page: '1' })}
            >
              {labels[key]}
            </button>
          ))}
        </nav>
        <AdminPanel
          key={tab}
          tab={tab}
          page={page}
          onPage={(value, replace = false) =>
            setSearch({ tab, page: String(value) }, { replace })
          }
        />
      </div>
    </section>
  )
}
const blankForm = () => ({
  name: '',
  type: '',
  price: '0',
  img: '',
  abv: '',
  orderCount: '0',
  latitude: '0',
  longitude: '0',
  image: '',
  stamps: '0',
  role: 'USER',
  pass: '',
})
type Draft = EditorDraft<ReturnType<typeof blankForm>, Item> & { invalidName?: boolean }
const emptyDraft = (): Draft => ({ form: blankForm(), editing: null, revision: Symbol() })
function AdminPanel({
  tab,
  page,
  onPage,
}: {
  tab: Tab
  page: number
  onPage: (value: number, replace?: boolean) => void
}) {
  const session = useSession()
  const user = session.data
  const client = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const authOwner = client.getQueryCache().find({ queryKey: ['session'], exact: true })
  const privacy = adminPrivacy(client)
  const failures = useSyncExternalStore(privacy.subscribe, privacy.snapshot)
  const unauthorizedReads = failures.filter((failure) => failure.auth === authOwner && failure.account === user)
  const ui = useUi()
  const query = useQuery<Page<Item>>({
    queryKey: ['admin', user?.id, tab, page],
    queryFn: () => fetchAdminPage(tab, page),
  })
  const lastPage = query.data ? Math.max(1, query.data.totalPages) : page
  const pageOutOfRange =
    query.isSuccess && query.data.page === page && page > lastPage
  useEffect(() => {
    if (pageOutOfRange && !query.isFetching) onPage(lastPage, true)
  }, [pageOutOfRange, query.isFetching, lastPage, onPage])
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const editInput = useRef<HTMLInputElement>(null)
  const editFocus = useRef<AdminEditFocusIntent | null>(null)
  const memberEditTrigger = useRef<HTMLButtonElement | null>(null)
  const sectionHeading = useRef<HTMLHeadingElement>(null)
  const memberSaveFocus = useRef<{ draft: Draft; source: HTMLElement; submitter: HTMLButtonElement; form: HTMLFormElement; target: HTMLButtonElement | null } | null>(null)
  const currentEditor = useRef({ draft, locationKey: location.key })
  currentEditor.current = { draft, locationKey: location.key }
  const { form, editing } = draft
  useLayoutEffect(() => {
    setDraft((current) => current.invalidName ? { ...current, invalidName: false } : current)
  }, [location.key, authOwner, user])
  useLayoutEffect(() => {
    const intent = editFocus.current
    editFocus.current = null
    if (!intent) return
    const currentAuth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
    const pending = useUi.getState().pending
    focusAdminEdit(intent, {
      revision: draft.revision, auth: currentAuth, account: currentAuth?.state.data as User | undefined,
      locationKey: location.key, input: editInput.current,
      ready: currentAuth?.state.status === 'success' && currentAuth.state.fetchStatus === 'idle' &&
        user?.role === 'ADMIN' && !['login', 'join', 'logout', 'settings-password'].some((key) => pending[key]),
    })
  }, [draft.revision, location.key, client, user])
  const [deleting, setDeleting] = useState<Item | null>(null)
  const deleteFocus = useRef<{ item: Item; locationKey: string; removed: boolean } | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)
  const [featureProduct, setFeatureProduct] = useState<Product | null>(null)
  const featureTrigger = useRef<HTMLButtonElement | null>(null)
  const idOf = (item: Item) => ('oId' in item ? item.oId : item.id)
  useEffect(() => subscribeAdminDeletion(client, (deletion) => {
    const currentAuth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
    if (currentAuth === authOwner && currentAuth?.state.data === user &&
        deletion.auth === authOwner && deletion.account === user &&
        deletion.actor === user?.id && deletion.tab === tab)
      setDraft((current) => reconcileDeletedEditor(current, deletion, idOf, emptyDraft))
  }), [client, user, authOwner, tab])
  const saveKey = `admin-${tab}-save`
  const deleteKey = `admin-${tab}-delete`
  function updateForm(form: ReturnType<typeof blankForm>) {
    setDraft((current) => ({ ...current, form, revision: Symbol(), invalidName: current.invalidName && form.name === current.form.name }))
  }
  function ownsMemberEdit(submitted: Draft, account = user) {
    const auth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
    return tab === 'users' && currentEditor.current.draft === submitted && currentEditor.current.locationKey === location.key &&
      auth === authOwner && auth?.state.data === account && auth?.state.status === 'success' && auth.state.fetchStatus === 'idle' &&
      account?.role === 'ADMIN' && !['login', 'join', 'logout', 'settings-password'].some((key) => useUi.getState().pending[key])
  }
  function returnMemberFocus(trigger: HTMLButtonElement | null) {
    const target = trigger?.isConnected ? trigger : sectionHeading.current
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
  function reset(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0 && document.activeElement === event.currentTarget && ownsMemberEdit(draft))
      returnMemberFocus(memberEditTrigger.current)
    memberEditTrigger.current = null
    setDraft(emptyDraft())
  }
  function edit(item: Item, event: MouseEvent<HTMLButtonElement>) {
    const next = blankForm()
    for (const key of Object.keys(next) as (keyof typeof next)[]) {
      if (key in item)
        next[key] = String(
          (item as unknown as Record<string, unknown>)[key] ?? '',
        )
    }
    const updated = { form: next, editing: item, revision: Symbol() }
    if (tab === 'users') memberEditTrigger.current = event.currentTarget
    const keyboard = event.detail === 0 && document.activeElement === event.currentTarget
    editFocus.current = keyboard ? { revision: updated.revision, trigger: event.currentTarget, auth: authOwner, account: user ?? undefined, locationKey: location.key } : null
    setDraft(updated)
    if (!keyboard) window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  async function refresh() {
    await client.invalidateQueries({ queryKey: ['admin', user?.id, tab] })
    if (tab === 'products' || tab === 'markets')
      await client.invalidateQueries({ queryKey: ['catalog'] })
  }
  function ownsAdminSession() {
    const auth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
    const pending = useUi.getState().pending
    return Boolean(auth && auth === authOwner && auth.state.data === user && auth.state.status === 'success' &&
      auth.state.fetchStatus === 'idle' && user?.role === 'ADMIN' &&
      !pending.login && !pending.join && !pending.logout && !pending['settings-password'])
  }
  function expireAdminSession() {
    if (!ownsAdminSession()) return
    // The route guard preserves the exact destination for the next login.
    client.clear()
    client.setQueryData(['session'], null)
    ui.error(new Error('관리자 로그인 상태가 만료되었습니다. 다시 로그인해 주세요.'))
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (draft.deleted) {
      ui.error(new Error('삭제된 항목에는 저장할 수 없습니다. 입력을 복사하거나 편집을 취소해 주세요.'))
      return
    }
    const submitted = draft
    const { form, editing } = submitted
    const intent = memberSaveFocus.current
    memberSaveFocus.current = null
    if (tab === 'users' && (!validAccountName(form.name.trim()) || !/[^\p{White_Space}]/u.test(form.name))) {
      setDraft((current) => current === submitted ? { ...current, invalidName: true } : current)
      editInput.current?.focus()
      return
    }
    const keyboard = event.isTrusted && intent?.draft === submitted && intent.form === event.currentTarget &&
      (event.nativeEvent as SubmitEvent).submitter === intent.submitter && document.activeElement === intent.source &&
      ownsMemberEdit(submitted) ? intent : null
    // The pending submit button becomes disabled; this owned form stays focusable.
    if (keyboard) keyboard.form.focus({ preventScroll: true })
    let anchor: HTMLHeadingElement | null = null
    let savedAccount = user
    const result = await ui.run(
      saveKey,
      async () => {
        try {
          if (tab === 'products') {
            const payload = {
              name: form.name.trim(),
              type: form.type,
              price: Number(form.price),
              img: form.img.trim(),
              abv: Number(form.abv),
              orderCount: Number(form.orderCount),
            }
            if (editing) await api.updateProduct(idOf(editing), payload)
            else await api.createProduct(payload)
          } else if (tab === 'markets') {
            const payload = {
              name: form.name.trim(),
              latitude: Number(form.latitude),
              longitude: Number(form.longitude),
              image: form.image.trim(),
            }
            if (editing) await api.updateMarket(idOf(editing), payload)
            else await api.createMarket(payload)
          } else if (tab === 'users' && editing) {
            await api.updateUser(idOf(editing), {
              name: form.name.trim(),
              stamps: Number(form.stamps),
              role: form.role,
              ...(form.pass ? { pass: form.pass } : {}),
            })
            await client.invalidateQueries({
              queryKey: ['account', idOf(editing)],
            })
            if (idOf(editing) === user?.id) {
              await client.invalidateQueries({ queryKey: ['session'] })
              const currentAuth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
              const refreshed = currentAuth?.state.data as User | undefined
              if (currentAuth === authOwner && user && refreshed?.id === user.id && refreshed.role === 'ADMIN')
                savedAccount = refreshed
            }
          }
          if (keyboard && ownsMemberEdit(submitted, savedAccount) && keyboard.form.isConnected && document.activeElement === keyboard.form) {
            anchor = sectionHeading.current
            anchor?.focus({ preventScroll: true })
          }
          await refresh()
          return true
        } catch (error) {
          if (error instanceof ApiClientError && error.status === 401) return false
          throw error
        }
      },
    )
    if (!result.ok) return
    if (!result.data) {
      expireAdminSession()
      return
    }
    ui.status(`${labels[tab]} 정보가 저장되었습니다.`)
    if (keyboard && anchor && document.activeElement === anchor && ownsMemberEdit(submitted, savedAccount))
      returnMemberFocus(keyboard.target)
    setDraft((current) =>
      current === submitted ? emptyDraft() : current,
    )
  }
  function openDelete(item: Item, event: MouseEvent<HTMLButtonElement>) {
    deleteFocus.current = event.detail === 0 && document.activeElement === event.currentTarget
      ? { item, locationKey: location.key, removed: false }
      : null
    setDeleting(item)
  }
  function deleteFocusFallback() {
    const intent = deleteFocus.current
    if (!intent?.removed || intent.item !== deleting || intent.locationKey !== currentEditor.current.locationKey || !ownsAdminSession()) return null
    const heading = sectionHeading.current
    heading?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    return heading
  }
  async function remove() {
    if (!deleting || !user) return
    const id = idOf(deleting)
    const revision = draft.revision
    const result = await ui.run(
      deleteKey,
      async () => {
        try {
          if (tab === 'products') await api.deleteProduct(id)
          if (tab === 'markets') await api.deleteMarket(id)
          if (tab === 'orders') await api.deleteOrder(id)
          if (tab === 'comments') await api.deleteComment(id)
          if (tab === 'users') await api.deleteUser(id)
          return true
        } catch (error) {
          if (error instanceof ApiClientError && error.status === 401) return false
          throw error
        }
      },
    )
    if (result.ok) {
      if (!result.data) {
        expireAdminSession()
        return
      }
      const currentAuth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
      if (!authOwner || currentAuth !== authOwner || currentAuth.state.data !== user || currentAuth.state.status !== 'success') return
      await client.cancelQueries({ queryKey: ['admin', user.id, tab] })
      const latestAuth = client.getQueryCache().find({ queryKey: ['session'], exact: true })
      if (latestAuth !== authOwner || latestAuth.state.data !== user || latestAuth.state.status !== 'success') return
      if (deleteFocus.current?.item === deleting) deleteFocus.current.removed = true
      ui.status(`${labels[tab]} 정보가 삭제되었습니다.`)
      client.setQueriesData<Page<Item>>({ queryKey: ['admin', user.id, tab] }, (data) => {
        if (!data || !data.items.some((item) => idOf(item) === id)) return data
        const total = Math.max(0, data.total - 1)
        return { ...data, items: data.items.filter((item) => idOf(item) !== id), total,
          totalPages: Math.ceil(total / data.size), hasNext: data.page * data.size < total }
      })
      publishAdminDeletion(client, { auth: authOwner, account: user, actor: user.id, tab, id, revision })
      setDeleting(null)
      if (tab === 'products')
        setFeatureProduct((current) => (current?.id === id ? null : current))
      await refresh()
      if (tab === 'comments') await client.invalidateQueries({ queryKey: ['reviews'] })
    }
  }
  async function complete(order: Order) {
    const result = await ui.run(
      `admin-order-complete-${order.oId}`,
      async () => {
        try {
          await api.completeOrder(order.oId)
        } catch (error) {
          if (error instanceof ApiClientError && error.status === 401) return false
          throw error
        }
        await refresh()
        return true
      },
    )
    if (!result.ok) return
    if (result.data) {
      ui.status('주문을 완료 처리했습니다.')
      return
    }
    expireAdminSession()
  }
  function loginAgain() {
    const cache = client.getQueryCache()
    const currentAuth = cache.find({ queryKey: ['session'], exact: true })
    if (!user || !currentAuth || currentAuth !== authOwner || currentAuth.state.status !== 'success' ||
        currentAuth.state.data !== user || currentAuth.state.fetchStatus !== 'idle') return
    const currentFailures = privacy.snapshot().filter((failure) => failure.auth === currentAuth && failure.account === user)
    if (currentFailures.some(({ query }) => query.state.fetchStatus !== 'idle')) return
    if (!unauthorizedReads.some((failure) => currentFailures.includes(failure) && cache.get(failure.query.queryHash) === failure.query)) return
    ui.clear()
    client.clear()
    client.setQueryData(['session'], null)
    navigate(`/account?${new URLSearchParams({ redirect: location.pathname + location.search })}`)
  }
  function field(
    key: keyof typeof form,
    label: string,
    options: {
      type?: string
      min?: number
      max?: number
      step?: string
      required?: boolean
      maxLength?: number
    } = {},
  ) {
    const invalidName = key === 'name' && tab === 'users' && draft.invalidName
    return (
      <label className="field-group" key={key}>
        <span>{label}</span>
        <input
          ref={key === 'name' ? editInput : undefined}
          className="form-control"
          aria-label={key === 'name' && tab === 'users' ? label : undefined}
          aria-invalid={invalidName || undefined}
          aria-describedby={invalidName ? 'admin-member-name-error' : undefined}
          type={options.type || 'text'}
          required={options.required !== false}
          maxLength={options.maxLength || 100}
          min={options.min}
          max={options.max}
          step={options.step}
          value={form[key]}
          onChange={(e) => updateForm({ ...form, [key]: e.target.value })}
        />
        {invalidName && <small id="admin-member-name-error" className="danger-text" role="alert">이름은 공백을 제외한 글자를 포함해 100자 이내로 입력해 주세요.</small>}
      </label>
    )
  }
  if (user && unauthorizedReads.length)
    return (
      <section className="admin-panel">
        <Empty title="다시 로그인해 주세요" description="로그인 상태가 바뀌어 관리자 정보를 표시하지 않았습니다.">
          <button className="btn btn-dark" onClick={loginAgain}
            disabled={session.fetchStatus !== 'idle' || unauthorizedReads.some(({ query }) => query.state.fetchStatus !== 'idle')}>
            다시 로그인
          </button>
        </Empty>
      </section>
    )
  const formVisible =
    tab === 'products' || tab === 'markets' || (tab === 'users' && editing)
  return (
    <>
      <section className="admin-panel">
        <div className="admin-section-heading">
          <div>
            <h2 ref={sectionHeading} tabIndex={-1}>{tab === 'comments' ? '후기' : labels[tab]} 관리</h2>
            <p>현재 목록을 확인하고 필요한 항목을 선택하세요.</p>
          </div>
          <div className="admin-list-tools">
            {query.data && <span className="result-count">총 {query.data.total}개</span>}
            <button
              className="btn btn-outline-dark btn-sm"
              disabled={query.isFetching}
              onClick={() => query.refetch()}
            >
              현재 탭 새로고침
            </button>
          </div>
        </div>
        {formVisible && (
          <form className="admin-form" onSubmit={save} tabIndex={tab === 'users' ? -1 : undefined} aria-label={tab === 'users' ? '회원 편집' : undefined}
            onInvalidCapture={() => { memberSaveFocus.current = null }}>
            <div className="admin-editor-heading">
              <h3>{labels[tab]} {editing ? '편집' : '등록'}</h3>
            </div>
            {draft.deleted && <p className="form-context deleted-editor-notice" role="status">
              이 항목은 삭제되어 저장할 수 없습니다. 현재 입력은 남겨두었습니다.
              필요한 내용을 복사하거나 편집을 취소해 주세요.
            </p>}
            {tab === 'products' && (
              <>
                {field('name', '상품명')}
                <label className="field-group">
                  <span>주종</span>
                  <select
                    className="form-select"
                    required
                    value={form.type}
                    aria-label="주종"
                    onChange={(e) => updateForm({ ...form, type: e.target.value })}
                  >
                    <option value="" disabled>
                      주종 선택
                    </option>
                    {categories.map((category) => (
                      <option key={category.label}>{category.label}</option>
                    ))}
                  </select>
                </label>
                {field('price', '가격', { type: 'number', min: 1 })}
                {field('img', '이미지 파일명')}
                {field('abv', '도수', {
                  type: 'number',
                  min: 0,
                  max: 100,
                  step: 'any',
                })}
                {field('orderCount', '누적 주문 수', {
                  type: 'number',
                  min: 0,
                })}
              </>
            )}
            {tab === 'markets' && (
              <>
                {field('name', '매장명')}
                {field('latitude', '위도', {
                  type: 'number',
                  min: -90,
                  max: 90,
                  step: 'any',
                })}
                {field('longitude', '경도', {
                  type: 'number',
                  min: -180,
                  max: 180,
                  step: 'any',
                })}
                {field('image', '이미지 경로 (선택)', {
                  required: false,
                  maxLength: 200,
                })}
              </>
            )}
            {tab === 'users' && (
              <>
                <div className="form-context">
                  <strong>{editing && idOf(editing)} 회원</strong>
                </div>
                {field('name', '이름')}
                {field('stamps', '스탬프', { type: 'number', min: 0 })}
                <label className="field-group">
                  <span>권한</span>
                  <select
                    className="form-select"
                    value={form.role}
                    disabled={Boolean(editing && idOf(editing) === user?.id)}
                    onChange={(e) => updateForm({ ...form, role: e.target.value })}
                  >
                    <option value="USER">일반 회원</option>
                    <option value="ADMIN">관리자</option>
                  </select>
                </label>
                {field('pass', '새 비밀번호 (선택)', {
                  type: 'password',
                  required: false,
                })}
              </>
            )}
            <div className="admin-form-actions">
              <button className="btn btn-dark" disabled={ui.pending[saveKey] || draft.deleted}
                onClick={(event) => {
                  const form = event.currentTarget.form, source = document.activeElement
                  memberSaveFocus.current = tab === 'users' && event.isTrusted && event.detail === 0 && form && source instanceof HTMLElement &&
                    (source === event.currentTarget || source instanceof HTMLInputElement && source.form === form) ?
                    { draft, source, submitter: event.currentTarget, form, target: memberEditTrigger.current } : null
                }}>
                {draft.deleted ? '저장할 수 없음' : editing ? '변경 저장' : `${labels[tab]} 등록`}
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={reset}
              >
                {editing ? '편집 취소' : '초기화'}
              </button>
            </div>
          </form>
        )}
        {tab === 'products' && featureProduct && user?.role === 'ADMIN' && (
          <ProductFeatureEditor
            key={`${user.id}:${featureProduct.id}`}
            product={featureProduct}
            userId={user.id}
            ownsSession={ownsAdminSession}
            onSessionExpired={expireAdminSession}
            onClose={() => {
              setFeatureProduct(null)
              if (featureTrigger.current?.isConnected)
                featureTrigger.current.focus()
            }}
          />
        )}
        {query.isPending || pageOutOfRange ? (
          <Loading />
        ) : query.isError ? (
          <Empty title={`${labels[tab]} 정보를 불러오지 못했습니다`}>
            <button onClick={() => query.refetch()}>다시 시도</button>
          </Empty>
        ) : query.data.items.length ? (
          <div
            className={`admin-table admin-table--${tab} ${tab === 'orders' ? 'order-admin-table' : ''}`}
          >
            <div
              className={`table-row table-head ${tab === 'orders' || tab === 'comments' || tab === 'users' ? 'wide' : ''}`}
            >
              {{
                products: ['ID', '상품명', '주종', '가격', '작업'],
                markets: ['ID', '매장명', '위치', '작업'],
                orders: ['주문', '회원', '방식', '상태', '금액', '작업'],
                comments: ['ID', '회원', '상품', '평점', '내용', '작업'],
                users: ['아이디', '이름', '권한', '스탬프', '작업'],
              }[tab].map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
            {query.data.items.map((item) => {
              const id = idOf(item)
              if (tab === 'orders') {
                const order = item as Order
                const completed = order.completed === 'Y'
                const completionUnavailable = completed || Boolean(ui.pending[`admin-order-complete-${order.oId}`])
                return (
                  <div key={id}>
                    <div className="table-row wide">
                      <button
                        className="text-button order-id"
                        aria-expanded={expanded === order.oId}
                        onClick={() =>
                          setExpanded(expanded === order.oId ? null : order.oId)
                        }
                      >
                        #{order.oId} {expanded === order.oId ? '▴' : '▾'}
                      </button>
                      <strong data-label="회원">
                        {order.userId ?? '탈퇴한 회원'}
                      </strong>
                      <span data-label="방식">
                        {orderType(order.orderType)}
                      </span>
                      <span
                        className={`badge ${completed ? '' : 'muted'}`}
                        data-label="상태"
                      >
                        {completed ? '완료' : '진행 중'}
                      </span>
                      <strong data-label="금액">
                        {orderMoney(order.totalPrice)}
                      </strong>
                      <div className="button-row table-actions">
                        <Link className="text-link" to={`/orders/${order.oId}`} aria-label={`주문 ${order.oId} 상세 보기`}>상세 보기</Link>
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-dark"
                          aria-disabled={completionUnavailable}
                          tabIndex={completed ? -1 : undefined}
                          onClick={() => { if (!completionUnavailable) void complete(order) }}
                        >
                          완료
                        </button>
                        <button
                          className="btn btn-sm btn-outline-danger"
                          onClick={(event) => openDelete(item, event)}
                        >
                          삭제
                        </button>
                      </div>
                    </div>
                    {expanded === order.oId && (
                      <div className="admin-order-detail">
                        <OrderLines order={order} />
                      </div>
                    )}
                  </div>
                )
              }
              return (
                <div
                  key={id}
                  className={`table-row ${tab === 'comments' || tab === 'users' ? 'wide' : ''}`}
                >
                  <span data-label="ID">{id}</span>
                  {tab === 'products' && (
                    <>
                      <strong data-label="상품명">{(item as Product).name}</strong>
                      <span data-label="주종">{(item as Product).type}</span>
                      <span data-label="가격">{money((item as Product).price)}원</span>
                    </>
                  )}
                  {tab === 'markets' && (
                    <>
                      <strong data-label="매장명">{(item as Market).name}</strong>
                      <span data-label="위치">
                        {Number((item as Market).latitude).toFixed(5)},{' '}
                        {Number((item as Market).longitude).toFixed(5)}
                      </span>
                    </>
                  )}
                  {tab === 'comments' && (
                    <>
                      <strong data-label="회원">{(item as Review).userId}</strong>
                      <Link data-label="상품" to={`/products/${(item as Review).productId}`}>
                        상품 #{(item as Review).productId}
                      </Link>
                      <span className="rating-stars" data-label="평점">
                        {'★'.repeat(
                          Math.max(
                            1,
                            Math.min(5, Math.round((item as Review).rating)),
                          ),
                        )}{' '}
                        {Number((item as Review).rating).toFixed(1)}
                      </span>
                      <p data-label="내용">{(item as Review).comment}</p>
                    </>
                  )}
                  {tab === 'users' && (
                    <>
                      <strong data-label="이름">{(item as User).name}</strong>
                      <span className="badge" data-label="권한">
                        {(item as User).role === 'ADMIN'
                          ? '관리자'
                          : '일반 회원'}
                      </span>
                      <span data-label="스탬프">{(item as User).stamps}개</span>
                    </>
                  )}
                  <div className="button-row table-actions">
                    {tab === 'products' && user?.role === 'ADMIN' && (
                      <button
                        className="btn btn-sm btn-outline-dark"
                        disabled={
                          ui.pending[featureSaveKey(user.id, Number(id))]
                        }
                        onClick={(event) => {
                          featureTrigger.current = event.currentTarget
                          setFeatureProduct(item as Product)
                        }}
                      >
                        특성 편집
                      </button>
                    )}
                    {tab !== 'comments' && (
                      <button
                        className="btn btn-sm btn-outline-dark"
                        onClick={(event) => edit(item, event)}
                      >
                        편집
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-outline-danger"
                      disabled={tab === 'users' && id === user?.id}
                      onClick={(event) => openDelete(item, event)}
                    >
                      삭제
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <Empty title={`등록된 ${labels[tab]} 정보가 없습니다`} />
        )}
        <Pagination page={pageOutOfRange ? undefined : query.data} onChange={onPage} />
      </section>
      {deleting && (
        <Confirm
          title={`${tab === 'comments' ? '후기' : labels[tab]}을 삭제할까요?`}
          description={`선택한 ${labels[tab]} #${idOf(deleting)} 정보를 삭제합니다.`}
          pending={ui.pending[deleteKey]}
          onCancel={() => setDeleting(null)}
          onConfirm={remove}
          fallbackFocus={deleteFocusFallback}
        />
      )}
    </>
  )
}
