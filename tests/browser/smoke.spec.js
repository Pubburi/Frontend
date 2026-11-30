import { expect, test as base } from '@playwright/test'
import { openCatalogFilters } from './catalog-filters'

// Self-authored UI fixtures exercise the browser contract.
const products = [
  { id: 901, name: '시험 탁주', type: '탁주', price: 6000, abv: 6, img: null, orderCount: 0 },
  { id: 902, name: '시험 사케', type: '사케', price: 12000, abv: 14, img: null, orderCount: 0 },
]
const pageOf = (items, size = 12, page = 1) => ({
  items: items.slice((page - 1) * size, page * size), page, size, total: items.length, totalPages: Math.ceil(items.length / size), hasNext: page * size < items.length,
})
const success = (data) => ({ data, message: 'ok', error: null })
const failure = (code) => ({ data: null, message: null, error: { code, message: code } })
const unknownFeatures = (productId) => ({ productId, volumeMl: null, description: null, tasteTags: null, aromaTags: null, sourceName: null, sourceUrl: null, sourceNote: null })
const emptyPreference = (surveyStatus = 'NOT_STARTED') => ({ surveyStatus, softPreferences: { categories: null, tasteTags: null, aromaTags: null, targetAbvPercent: null }, hardConstraints: { minPriceKrw: null, maxPriceKrw: null, minAbvPercent: null, maxAbvPercent: null } })

const test = base.extend({
  api: [async ({ page }, use) => {
    const state = {
      user: null, catalogFailures: 0, sessionFailures: 0, orderFailures: 0,
      catalog: products.map((item) => ({ ...item })), markets: [], reviews: [], orders: [], features: {}, preferences: {}, favorites: {},
      suggestions: {},
      users: [
        { id: 'member', name: '시험회원', role: 'USER', stamps: 3 },
        { id: 'other', name: '다른회원', role: 'USER', stamps: 0 },
        { id: 'admin', name: '관리회원', role: 'ADMIN', stamps: 0 },
      ],
      calls: [], unexpected: [], pageErrors: [],
    }
    page.on('pageerror', (error) => state.pageErrors.push(error.message))
    await page.route('**/api/**', async (route) => {
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/users/me/notifications') return route.fulfill({ status: 404, json: { data: null, error: { code: 'NOTIFICATIONS_NOT_SUPPORTED' } } })
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/users/me/cart') return route.fulfill({ status: 404, json: { data: null, error: { code: 'CART_NOT_SUPPORTED' } } })
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.slice('/api'.length)
      const method = request.method()
      const body = request.postData() ? request.postDataJSON() : null
      state.calls.push({ method, path, query: Object.fromEntries(url.searchParams), body })
      if (method === 'POST' && path === '/auth/login') {
        state.user = state.users.find((user) => user.id === body.id) || null
        await route.fulfill({ status: state.user ? 200 : 401, json: state.user ? success(state.user) : failure('UNAUTHORIZED') })
        return
      }
      if (method === 'POST' && path === '/auth/logout') {
        state.user = null
        await route.fulfill({ json: success(true) })
        return
      }
      if (method === 'GET' && path === '/users/id-available') {
        await route.fulfill({ json: success({ available: !state.users.some((user) => user.id === url.searchParams.get('id')) }) })
        return
      }
      if (method === 'POST' && path === '/users') {
        if (state.users.some((user) => user.id === body.id)) { await route.fulfill({ status: 400, json: failure('BAD_REQUEST') }); return }
        const user = { id: body.id, name: body.name, role: 'USER', stamps: 0 }
        state.users.push(user)
        await route.fulfill({ status: 201, json: success(true) })
        return
      }
      if (request.method() === 'GET' && path === '/auth/me') {
        if (state.sessionFailures > 0) {
          state.sessionFailures -= 1
          await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
          return
        }
        await route.fulfill({
          status: state.user ? 200 : 401,
          json: state.user ? success(state.user) : failure('UNAUTHORIZED'),
        })
        return
      }
      if (path === '/users/me/preferences' && ['GET', 'PUT'].includes(method)) {
        if (!state.user) { await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }); return }
        if (method === 'PUT') {
          const normalize = (tags) => tags === null ? null : tags.map((tag) => tag.trim().toLowerCase()).sort()
          state.preferences[state.user.id] = { ...body, softPreferences: { ...body.softPreferences, categories: body.softPreferences.categories?.toSorted() ?? null, tasteTags: normalize(body.softPreferences.tasteTags), aromaTags: normalize(body.softPreferences.aromaTags) } }
        }
        await route.fulfill({ json: success(state.preferences[state.user.id] ?? emptyPreference()) })
        return
      }
      if (path === '/users/me/favorites' && method === 'GET') {
        if (!state.user) { await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }); return }
        const ids = state.favorites[state.user.id] ?? []
        const items = ids.map((id) => state.catalog.find((item) => item.id === id)).filter(Boolean)
        const page = Number(url.searchParams.get('page') || 1)
        const size = Number(url.searchParams.get('size') || 20)
        await route.fulfill({ json: success({ items: items.slice((page - 1) * size, page * size), page, size, total: items.length, totalPages: Math.ceil(items.length / size), hasNext: page * size < items.length }) })
        return
      }
      if (/^\/users\/me\/favorites\/\d+$/.test(path) && ['GET', 'PUT', 'DELETE'].includes(method)) {
        if (!state.user) { await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }); return }
        const productId = Number(path.split('/').at(-1))
        if (method === 'GET') {
          await route.fulfill({ json: success({ productId, favorited: state.catalog.some((item) => item.id === productId) && (state.favorites[state.user.id] ?? []).includes(productId) }) })
          return
        }
        if (method === 'PUT' && !state.catalog.some((item) => item.id === productId)) { await route.fulfill({ status: 404, json: failure('NOT_FOUND') }); return }
        const ids = state.favorites[state.user.id] ?? []
        if (method === 'PUT') state.favorites[state.user.id] = ids.includes(productId) ? ids : [productId, ...ids]
        else state.favorites[state.user.id] = ids.filter((id) => id !== productId)
        await route.fulfill({ json: success({ productId, favorited: method === 'PUT' }) })
        return
      }
      if (request.method() === 'GET' && path === '/products') {
        if (state.catalogFailures > 0) {
          state.catalogFailures -= 1
          await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
          return
        }
        const q = url.searchParams.get('q') || ''
        const type = url.searchParams.get('type') || ''
        const items = state.catalog.filter((item) => (!type || item.type === type) && item.name.includes(q))
        await route.fulfill({ json: success(pageOf(items, Number(url.searchParams.get('size') || 12), Number(url.searchParams.get('page') || 1))) })
        return
      }
      if (method === 'GET' && path === '/products/suggestions') {
        const q = url.searchParams.get('q')
        await route.fulfill({ json: success({ items: state.suggestions[q] ?? [] }) })
        return
      }
      if (/^\/(admin\/)?products\/\d+\/features$/.test(path)) {
        const productId = Number(path.split('/').at(-2))
        if (!state.catalog.some((item) => item.id === productId)) {
          await route.fulfill({ status: 404, json: failure('NOT_FOUND') })
          return
        }
        if (method === 'GET' && !path.startsWith('/admin/')) {
          await route.fulfill({ json: success(state.features[productId] ?? unknownFeatures(productId)) })
          return
        }
        if (method === 'PUT' && path.startsWith('/admin/')) {
          if (state.user?.role !== 'ADMIN') {
            await route.fulfill({ status: state.user ? 403 : 401, json: failure(state.user ? 'FORBIDDEN' : 'UNAUTHORIZED') })
            return
          }
          const normalizeTags = (tags) => tags === null ? null : tags.map((tag) => tag.trim().toLowerCase()).sort()
          state.features[productId] = { ...body, productId, tasteTags: normalizeTags(body.tasteTags), aromaTags: normalizeTags(body.aromaTags) }
          await route.fulfill({ json: success(state.features[productId]) })
          return
        }
      }
      if (request.method() === 'GET' && path === '/markets') {
        await route.fulfill({ json: success(pageOf(state.markets, Number(url.searchParams.get('size') || 12), Number(url.searchParams.get('page') || 1))) })
        return
      }
      if (request.method() === 'GET' && path === '/products/999/comments') {
        await route.fulfill({ status: 404, json: failure('NOT_FOUND') })
        return
      }
      if (request.method() === 'GET' && state.catalog.some((item) => path === `/products/${item.id}/comments`)) {
        const productId = Number(path.split('/')[2])
        const reviews = state.reviews.filter((review) => review.productId === productId)
        const sort = url.searchParams.get('sort') || 'latest'
        const ordered = reviews.toSorted((a, b) => (sort === 'rating_desc' ? b.rating - a.rating : sort === 'rating_asc' ? a.rating - b.rating : 0) || b.id - a.id)
        const visible = ordered.map(({ tasteTags, ...item }) => url.searchParams.get('includeTasteTags') === 'true' ? { ...item, tasteTags: tasteTags ?? [] } : item)
        const data = pageOf(visible, Number(url.searchParams.get('size') || 10), Number(url.searchParams.get('page') || 1))
        if (url.searchParams.get('includeSummary') === 'true') data.ratingSummary = { count: reviews.length, average: reviews.length ? Math.round(reviews.reduce((sum, item) => sum + item.rating, 0) / reviews.length * 100) / 100 : null }
        await route.fulfill({ json: success(data) })
        return
      }
      if (request.method() === 'GET' && /^\/products\/\d+$/.test(path)) {
        const product = state.catalog.find((item) => item.id === Number(path.split('/').at(-1)))
        await route.fulfill({ status: product ? 200 : 404, json: product ? success(product) : failure('NOT_FOUND') })
        return
      }
      if (method === 'GET' && /^\/users\/[^/]+\/(profile|orders)$/.test(path)) {
        if (!state.user) { await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }); return }
        if (state.user.role !== 'ADMIN' && state.user.id !== path.split('/')[2]) { await route.fulfill({ status: 403, json: failure('FORBIDDEN') }); return }
      }
      if (method === 'GET' && /^\/users\/[^/]+\/profile$/.test(path)) {
        const user = state.users.find((item) => item.id === path.split('/')[2]) || state.user
        await route.fulfill({ json: success({ user, grade: { title: '씨앗', to: 7, step: 3, stepMax: 10 } }) })
        return
      }
      if (method === 'GET' && /^\/users\/[^/]+\/orders$/.test(path)) {
        await route.fulfill({ json: success(pageOf(state.orders.filter((order) => order.userId === path.split('/')[2]), 10)) })
        return
      }
      if (method === 'POST' && path === '/orders') {
        if (state.orderFailures > 0) { state.orderFailures -= 1; await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }); return }
        const details = body.details.map((detail, i) => {
          const item = state.catalog.find((product) => product.id === detail.productId)
          return { id: i + 1, productId: item.id, name: item.name, type: item.type, quantity: detail.quantity, unitPrice: item.price, sumPrice: item.price * detail.quantity, priceBasis: 'ORDER_SNAPSHOT' }
        })
        const order = { ...body, oId: 500 + state.orders.length, completed: 'N', orderTime: '2026-10-31T10:00:00', details, totalPrice: details.reduce((sum, item) => sum + item.sumPrice, 0), priceBasis: 'ORDER_SNAPSHOT' }
        state.orders.push(order)
        await route.fulfill({ json: success(order) })
        return
      }
      if (method === 'POST' && path === '/comments') {
        const review = { ...body, id: 100 + state.reviews.length, userId: state.user.id }
        state.reviews.push(review)
        await route.fulfill({ json: success(review) })
        return
      }
      if (/^\/comments\/\d+$/.test(path) && ['PUT', 'DELETE'].includes(method)) {
        const id = Number(path.split('/').at(-1))
        if (method === 'PUT') Object.assign(state.reviews.find((review) => review.id === id), body)
        else state.reviews = state.reviews.filter((review) => review.id !== id)
        await route.fulfill({ json: success(true) })
        return
      }
      if (method === 'GET' && ['/admin/orders', '/admin/comments', '/admin/users'].includes(path)) {
        const items = path === '/admin/orders' ? state.orders : path === '/admin/comments' ? state.reviews : state.users
        await route.fulfill({ json: success(pageOf(items, Number(url.searchParams.get('size') || 20), Number(url.searchParams.get('page') || 1))) })
        return
      }
      if (path === '/admin/products' && method === 'POST') {
        state.catalog.push({ ...body, id: 1000 + state.catalog.length })
        await route.fulfill({ json: success(true) })
        return
      }
      if (/^\/admin\/products\/\d+$/.test(path) && ['PUT', 'DELETE'].includes(method)) {
        const id = Number(path.split('/').at(-1))
        if (method === 'PUT') Object.assign(state.catalog.find((product) => product.id === id), body)
        else state.catalog = state.catalog.filter((product) => product.id !== id)
        await route.fulfill({ json: success(true) })
        return
      }
      if (path === '/admin/markets' && method === 'POST') {
        state.markets.push({ ...body, id: 2000 + state.markets.length })
        await route.fulfill({ json: success(true) })
        return
      }
      if (/^\/admin\/markets\/\d+$/.test(path) && ['PUT', 'DELETE'].includes(method)) {
        const id = Number(path.split('/').at(-1))
        if (method === 'PUT') Object.assign(state.markets.find((market) => market.id === id), body)
        else state.markets = state.markets.filter((market) => market.id !== id)
        await route.fulfill({ json: success(true) })
        return
      }
      if (/^\/admin\/users\/[^/]+$/.test(path) && ['PUT', 'DELETE'].includes(method)) {
        const id = path.split('/').at(-1)
        if (method === 'PUT') Object.assign(state.users.find((user) => user.id === id), body)
        else state.users = state.users.filter((user) => user.id !== id)
        await route.fulfill({ json: success(true) })
        return
      }
      if (/^\/admin\/orders\/\d+\/complete$/.test(path) && method === 'PATCH') {
        state.orders.find((order) => order.oId === Number(path.split('/')[3])).completed = 'Y'
        await route.fulfill({ json: success(true) })
        return
      }
      if (/^\/admin\/(orders|comments)\/\d+$/.test(path) && method === 'DELETE') {
        const id = Number(path.split('/').at(-1))
        if (path.includes('/orders/')) state.orders = state.orders.filter((order) => order.oId !== id)
        else state.reviews = state.reviews.filter((review) => review.id !== id)
        await route.fulfill({ json: success(true) })
        return
      }
      state.unexpected.push(`${request.method()} ${url.pathname}${url.search}`)
      await route.fulfill({ status: 501, json: failure('UNEXPECTED_TEST_REQUEST') })
    })
    await use(state)
    expect(state.unexpected, 'Every API request must have an explicit fixture').toEqual([])
    expect(state.pageErrors, 'The production bundle must not throw browser errors').toEqual([])
  }, { auto: true }],
})

test.describe('현재 페이지의 모바일 메뉴', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  for (const method of ['touch', 'keyboard']) test(`현재 메뉴 ${method} 선택과 같은 URL Back은 메뉴만 닫음`, async ({ page }) => {
    await page.goto('/products')
    const input = page.getByLabel('상품 검색', { exact: true })
    await input.fill('아직 수정 중인 검색')
    await openCatalogFilters(page)
    await page.getByLabel('최대 가격(원)', { exact: true }).fill('9000')
    await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }))
    const original = await page.evaluate(() => history.state.key)
    const toggle = page.getByRole('button', { name: '메뉴 열기', exact: true })
    const current = page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true })
    const home = page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '홈', exact: true })
    await expect(current).toBeVisible()
    await expect(home).toBeHidden()
    if (method === 'touch') await toggle.tap()
    else { await toggle.evaluate((button) => button.focus({ preventScroll: true })); await toggle.press('Enter'); await current.evaluate((link) => link.focus({ preventScroll: true })) }
    const before = await page.evaluate(() => scrollY)
    if (method === 'touch') await current.tap()
    else await current.press('Enter')
    await expect.poll(() => page.evaluate(() => history.state.key)).not.toBe(original)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(current).toBeVisible()
    await expect(home).toBeHidden()
    await expect(page).toHaveURL('/products')
    await expect(input).toHaveValue('아직 수정 중인 검색')
    await expect(page.getByLabel('최대 가격(원)', { exact: true })).toHaveValue('9000')
    expect(await page.evaluate(() => scrollY)).toBe(before)

    const beforeBack = await page.evaluate(() => {
      const previous = history.state?.key
      history.pushState({ ...history.state, key: 'mobile-menu-back-entry' }, '', location.href)
      dispatchEvent(new PopStateEvent('popstate'))
      return previous
    })
    await toggle.tap()
    await page.goBack()
    await expect.poll(() => page.evaluate(() => history.state?.key)).toBe(beforeBack)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(input).toHaveValue('아직 수정 중인 검색')
    await expect(page.getByLabel('최대 가격(원)', { exact: true })).toHaveValue('9000')

    await toggle.tap()
    await home.focus()
    await home.press('Escape')
    await expect(toggle).toBeFocused()
    await expect(home).toBeHidden()

    await toggle.tap()
    await home.tap()
    await expect(page).toHaveURL('/')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })
})

test('홈의 전체 둘러보기에서 기존 목록 검색도 그대로 사용할 수 있음', async ({ page, api }, info) => {
  await page.goto('/')
  await page.getByRole('link', { name: '전체 주류 둘러보기', exact: true }).click()
  await expect(page).toHaveURL('/products')
  await expect(page.getByRole('heading', { name: '전체 주류 둘러보기', level: 1, exact: true })).toBeVisible()
  const search = page.locator('form.filter-panel')
  await search.getByLabel('상품 검색', { exact: true }).fill('시험 탁주')
  await expect(search.getByLabel('상품 검색', { exact: true })).toHaveValue('시험 탁주')
  await search.getByRole('button', { name: '검색하기', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(1)
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === '시험 탁주')
  await info.attach('existing-search-path.json', { body: JSON.stringify({ path: ['/', '/products', '/products?q=시험 탁주'], keywordEntries: 1, productReads: api.calls.filter((call) => call.path === '/products').map((call) => call.query) }), contentType: 'application/json' })
})

for (const width of [1440, 390]) {
  test(`홈 직접 검색 ${width}px는 제출 전 조회 없이 검색어를 결과 URL·입력·요청으로 연결`, async ({ page, api }, info) => {
    const keyword = '시험 & 사케+100% / #?'
    Object.assign(api.catalog[0], { name: keyword, orderCount: 314159 })
    await page.setViewportSize({ width, height: 900 }); await page.goto('/')
    await expect(page.getByRole('heading', { name: '취향과 순간에 어울리는 한 잔', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '주문 수량으로 둘러보기', exact: true })).toHaveCount(0)
    const lead = page.getByRole('region', { name: '취향과 순간에 어울리는 한 잔', exact: true })
    await expect(lead.locator('img')).toHaveCount(1)
    const cover = lead.locator('img')
    await expect(cover).toHaveAttribute('alt', '')
    await expect.poll(() => cover.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0)
    const screenshot = info.outputPath(`home-${width}.png`)
    await page.screenshot({ path: screenshot }); await info.attach(`home-${width}`, { path: screenshot, contentType: 'image/png' })
    const search = page.getByRole('search', { name: '홈 상품 검색', exact: true })
    expect(await search.count()).toBe(1)
    const input = search.getByLabel('상품 검색', { exact: true }), submit = search.getByRole('button', { name: '검색하기', exact: true })
    await submit.focus()
    await page.keyboard.press('Tab')
    await expect(lead.getByRole('link', { name: '전체 주류 둘러보기', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(lead.getByRole('link', { name: '예산으로 찾기', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    const category = page.getByRole('link', { name: '탁주', exact: true })
    await expect(category).toBeFocused()
    await expect(category).toHaveAttribute('href', '/products?type=%ED%83%81%EC%A3%BC&sort=name&page=1')
    await expect(page.getByRole('button', { name: '입문', exact: true })).toBeVisible()
    await expect(input).toHaveAttribute('maxlength', '100')
    await input.fill(`  ${keyword}  `); await input.press('Tab'); await expect(submit).toBeFocused()
    await expect(page).toHaveURL('/')
    expect(api.calls.filter((call) => ['/products', '/products/popular'].includes(call.path))).toEqual([])
    const boxes = await search.evaluate((node) => ({ width: document.documentElement.scrollWidth, header: document.querySelector('.topbar').getBoundingClientRect().bottom, controls: [...node.querySelectorAll('input,button')].map((control) => { const r = control.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }) }))
    expect(boxes.width).toBeLessThanOrEqual(width)
    for (const box of boxes.controls) { expect(box.left).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(width); expect(box.top).toBeGreaterThanOrEqual(boxes.header); expect(box.bottom).toBeLessThanOrEqual(900); expect(box.height).toBeGreaterThanOrEqual(44) }
    if (width === 390) { await page.keyboard.press('Shift+Tab'); await expect(input).toBeFocused(); await input.press('Enter') } else await submit.click()
    await expect(page).toHaveURL((url) => url.pathname === '/products' && url.searchParams.get('q') === keyword && url.searchParams.get('sort') === 'name' && url.searchParams.get('page') === '1')
    await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue(keyword)
    await expect(page.locator('.product-card')).toHaveCount(1)
    await expect(page.locator('.product-card')).not.toContainText(/시연 주문|314,?159/)
    const sort = page.getByRole('combobox', { name: '정렬', exact: true })
    await expect(sort).toHaveValue('name')
    await expect(sort.locator('option')).toHaveText(['이름순', '낮은 가격순', '높은 가격순'])
    expect(api.calls.filter((call) => call.path === '/products')).toEqual([expect.objectContaining({ method: 'GET', query: { q: keyword, sort: 'name', page: '1', size: '12' } })])
    await page.getByRole('link', { name: keyword, exact: true }).press('Enter')
    await expect(page).toHaveURL('/products/901')
    await expect(page.getByRole('heading', { name: keyword, level: 1, exact: true })).toBeVisible()
    await expect(page.getByLabel('상품 정보', { exact: true })).not.toContainText(/시연 주문|314,?159/)
    expect(api.calls.filter((call) => call.path === '/products/popular')).toEqual([])
    await info.attach('direct-search-path.json', { body: JSON.stringify({ path: ['/', '/products?q=' + keyword], keywordEntries: 1, intermediateCatalogPage: false, boxes }), contentType: 'application/json' })
  })
}

const homeSearchInput = (page) => page.getByRole('combobox', { name: '상품 검색', exact: true })
const suggestions = (page) => page.getByRole('listbox', { name: '상품 바로가기', exact: true })
const suggestionReads = (api) => api.calls.filter(({ path }) => path === '/products/suggestions')

test('홈 상품 제안은 중복 이름과 특수문자를 그대로 표시하고 키보드로 정확한 상세에 연결', async ({ page, api }) => {
  const name = '시험_%\\표본 <b>'
  api.catalog.forEach((item) => Object.assign(item, { name, type: '탁주', price: 0 }))
  api.suggestions['시험_%'] = api.catalog.map(({ id, name, type, price }) => ({ id, name, type, price }))
  api.suggestions['시험_%'].push(...Array.from({ length: 6 }, (_, index) => ({
    id: 910 + index, name: `${name} ${index}`, type: '탁주', price: 0,
  })))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const input = homeSearchInput(page)
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  await input.fill('시험_%')
  const options = suggestions(page).getByRole('option')
  await expect(options).toHaveCount(8)
  const second = suggestions(page).getByRole('option', { name: /상품 번호 902/ })
  await expect(second).toContainText(name)
  await expect(second).toContainText('탁주 · 0원')
  await expect(second.locator('b')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await input.press('ArrowUp')
  await expect(options.last()).toHaveAttribute('aria-selected', 'true')
  expect(await options.last().evaluate((option) => {
    const row = option.getBoundingClientRect(), list = option.parentElement.getBoundingClientRect()
    return row.bottom <= list.bottom && row.top >= list.top
  })).toBe(true)
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-activedescendant', await options.last().getAttribute('id'))
  await input.press('Escape')
  await expect(suggestions(page)).toHaveCount(0)
  await expect(input).toHaveValue('시험_%')
  await input.press('ArrowDown')
  await expect(second).toBeVisible()
  await input.press('Tab')
  await expect(page.getByRole('button', { name: '검색하기', exact: true })).toBeFocused()
  await expect(suggestions(page)).toHaveCount(0)
  await page.keyboard.press('Shift+Tab')
  await expect(second).toBeVisible()
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await input.press('Enter')
  await expect(page).toHaveURL('/products/902')
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible()
  expect(suggestionReads(api).map(({ query }) => query)).toEqual(Array(3).fill({ q: '시험_%' }))
  expect(api.calls.filter(({ path }) => path === '/products')).toEqual([])
})

for (const { width, nativeBack } of [{ width: 1280, nativeBack: true }, { width: 1440, nativeBack: false }]) {
  test(`홈 상품 제안 ${nativeBack ? '브라우저 뒤로' : '상세 복귀 링크'}는 원래 입력과 최신 상품을 복원한다`, async ({ page, api }) => {
    const keyword = '  시험_%  '
    const home = '/?from=autocomplete#main-content'
    api.suggestions[keyword] = api.catalog.map(({ id, name, type, price }) => ({ id, name, type, price }))
    await page.setViewportSize({ width, height: 900 })
    await page.goto(home)
    const entry = await page.evaluate(() => history.state?.key ?? 'default')
    const input = homeSearchInput(page)
    await input.fill(keyword)
    await expect(suggestions(page).getByRole('option')).toHaveCount(2)
    await input.press('ArrowUp')
    await input.press('Enter')
    await expect(page).toHaveURL('/products/902')
    await expect(page.getByRole('heading', { name: '시험 사케', level: 1, exact: true })).toBeVisible()
    const back = page.getByRole('link', { name: '검색 제안으로 돌아가기', exact: true })
    await expect(back).toHaveAttribute('href', home)

    const [takju, sake] = api.suggestions[keyword]
    api.suggestions[keyword] = nativeBack ? [{ ...sake, name: '새로 표기한 사케', price: 13500 }, takju] : [takju]
    let release, started = false
    const pending = new Promise((resolve) => { release = resolve })
    await page.route('**/api/products/suggestions?**', async (route) => {
      started = true
      await pending
      return route.fallback()
    })
    try {
      if (nativeBack) await page.goBack()
      else await back.press('Enter')
      await expect(page).toHaveURL(home)
      expect(await page.evaluate(() => history.state?.key ?? 'default')).toBe(entry)
      await expect(input).toBeFocused()
      await expect(input).toHaveValue(keyword)
      await expect.poll(() => started).toBe(true)
      await expect(suggestions(page)).toHaveCount(0)
      release()

      if (nativeBack) {
        const fresh = suggestions(page).getByRole('option', { name: /새로 표기한 사케/ })
        await expect(fresh).toContainText('13,500원')
        await expect(fresh).toHaveAttribute('aria-selected', 'true')
        await expect(input).toHaveAttribute('aria-activedescendant', await fresh.getAttribute('id'))
        await expect(suggestions(page)).not.toContainText('12,000원')
      } else {
        await expect(suggestions(page).getByRole('option')).toHaveCount(1)
        await expect(input).not.toHaveAttribute('aria-activedescendant')
      }
      await expect(input).toBeFocused()
      expect(suggestionReads(api).map(({ query }) => query.q)).toEqual([keyword, keyword])
    } finally { release() }
  })
}

test.describe('홈 상품 제안 터치', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('상품 옵션을 한 번 탭하면 현재 ID 상세로 이동', async ({ page, api }) => {
    api.suggestions['시험'] = api.catalog.map(({ id, name, type, price }) => ({ id, name, type, price }))
    await page.goto('/')
    await homeSearchInput(page).fill('시험')
    await suggestions(page).getByRole('option', { name: /시험 사케/ }).tap()
    await expect(page).toHaveURL('/products/902')
    await expect(page.getByRole('heading', { level: 1, name: '시험 사케', exact: true })).toBeVisible()
    api.suggestions['시험'][1].price = 14000
    await page.getByRole('link', { name: '검색 제안으로 돌아가기', exact: true }).tap()
    await expect(page).toHaveURL('/')
    await expect(homeSearchInput(page)).toHaveValue('시험')
    await expect(homeSearchInput(page)).not.toBeFocused()
    await expect(suggestions(page).getByRole('option', { name: /시험 사케/ })).toContainText('14,000원')
    await page.getByRole('heading', { name: '취향과 순간에 어울리는 한 잔', exact: true }).tap()
    await expect(suggestions(page)).toHaveCount(0)
    expect(suggestionReads(api).map(({ query }) => query.q)).toEqual(['시험', '시험'])
  })

  test('홈 상품 제안이 열려 있어도 검색하기 버튼을 탭하면 원문으로 검색', async ({ page, api }) => {
    api.suggestions['시험'] = api.catalog.map(({ id, name, type, price }) => ({ id, name, type, price }))
    await page.goto('/')
    await homeSearchInput(page).fill('시험')
    await expect(suggestions(page).getByRole('option')).toHaveCount(2)
    const submit = await page.getByRole('button', { name: '검색하기', exact: true }).boundingBox()
    await page.touchscreen.tap(submit.x + submit.width / 2, submit.y + submit.height / 2)
    await expect(page).toHaveURL((url) => url.pathname === '/products' && url.searchParams.get('q') === '시험')
    await expect(page.locator('.product-card')).toHaveCount(2)
  })
})

test('홈 복귀의 지연 제안은 뒤이어 변경한 검색어와 이동한 포커스를 덮지 않는다', async ({ page, api }) => {
  await page.addInitScript(() => {
    const fetchWithSignal = window.fetch.bind(window)
    window.fetch = (request, init) => typeof request === 'string' && new URL(request, location.href).pathname === '/api/products/suggestions'
      ? fetchWithSignal(request, { ...init, signal: undefined }) : fetchWithSignal(request, init)
  })
  api.suggestions['처음'] = [{ id: 902, name: '처음 제안', type: '사케', price: 12000 }]
  api.suggestions['다음'] = [{ id: 901, name: '다음 제안', type: '탁주', price: 6000 }]
  await page.goto('/')
  const input = homeSearchInput(page)
  await input.fill('처음')
  await expect(suggestions(page)).toContainText('처음 제안')
  await input.press('ArrowDown')
  await input.press('Enter')
  await expect(page).toHaveURL('/products/902')
  await expect(page.getByRole('heading', { name: '시험 사케', level: 1, exact: true })).toBeVisible()
  let release, started = false
  const pending = new Promise((resolve) => { release = resolve })
  await page.route('**/api/products/suggestions?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== '처음') return route.fallback()
    started = true
    await pending
    return route.fallback()
  })
  try {
    await page.goBack()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('처음')
    await expect.poll(() => started).toBe(true)
    await input.fill('다음')
    await expect(suggestions(page)).toContainText('다음 제안')
    await input.press('Tab')
    const submit = page.getByRole('button', { name: '검색하기', exact: true })
    await expect(submit).toBeFocused()
    const old = page.waitForResponse((reply) => new URL(reply.url()).searchParams.get('q') === '처음')
    release()
    await (await old).finished()
    await expect(input).toHaveValue('다음')
    await expect(submit).toBeFocused()
    await expect(suggestions(page)).toHaveCount(0)
  } finally { release() }
})

test('같은 검색어로 돌아온 뒤 늦은 이전 상품 제안이 현재 목록을 덮지 않음', async ({ page, api }) => {
  await page.addInitScript(() => {
    const fetchWithSignal = window.fetch.bind(window)
    window.fetch = (request, init) => {
      if (typeof request !== 'string' || new URL(request, location.href).pathname !== '/api/products/suggestions') return fetchWithSignal(request, init)
      // Exercise a response that settles even when the caller cancels its signal.
      return fetchWithSignal(request, { ...init, signal: undefined })
    }
  })
  api.suggestions['처음'] = [{ id: 902, name: '같은 입력의 새 제안', type: '사케', price: 12000 }]
  api.suggestions['다음'] = [{ id: 903, name: '다음 입력의 제안', type: '사케', price: 12000 }]
  let release, started = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/products/suggestions?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== '처음' || started) return route.fallback()
    started = true
    await gate
    await route.fulfill({ json: success({ items: [{ id: 901, name: '지연된 옛 제안', type: '탁주', price: 6000 }] }) })
  })
  try {
    await page.goto('/')
    const input = homeSearchInput(page)
    await input.fill('처음'); await expect.poll(() => started).toBe(true)
    await input.fill('다음'); await expect(suggestions(page)).toContainText('다음 입력의 제안')
    await input.fill('처음'); await expect(suggestions(page)).toContainText('같은 입력의 새 제안')
    const old = page.waitForResponse((reply) => new URL(reply.url()).searchParams.get('q') === '처음')
    release()
    await (await old).finished()
    await expect(suggestions(page)).toContainText('같은 입력의 새 제안')
    await expect(suggestions(page)).not.toContainText('지연된 옛 제안')
    await expect(input).toHaveValue('처음')
  } finally { release() }
})

test('한글 조합 중에는 제안과 Enter 검색을 보류하고 확정한 글자로만 조회', async ({ page, api }) => {
  await page.clock.install()
  api.suggestions['시험'] = api.catalog.map(({ id, name, type, price }) => ({ id, name, type, price }))
  await page.goto('/')
  const input = homeSearchInput(page)
  await input.fill('시'); await page.clock.runFor(250)
  expect(suggestionReads(api)).toEqual([])
  await input.fill('시험'); await page.clock.runFor(210)
  await expect(suggestions(page).getByRole('option')).toHaveCount(2)
  await input.press('ArrowDown')
  await input.dispatchEvent('compositionstart')
  await input.fill('새 이')
  await page.clock.runFor(250)
  await input.press('Enter')
  await expect(page).toHaveURL('/')
  await expect(suggestions(page)).toHaveCount(0)
  expect(suggestionReads(api).map(({ query }) => query.q)).toEqual(['시험'])
  await input.fill('새 이름')
  await input.dispatchEvent('compositionend', { data: '름' })
  await page.clock.runFor(210)
  await expect.poll(() => suggestionReads(api).map(({ query }) => query.q)).toEqual(['시험', '새 이름'])
  await input.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/products' && url.searchParams.get('q') === '새 이름')
})

for (const status of [503, 200]) test(`홈 상품 제안 ${status === 503 ? '장애' : '잘못된 응답'}에도 원문으로 직접 검색`, async ({ page, api }) => {
  const keyword = '시험 & 사케+100% / #?'
  api.catalog[0].name = keyword
  await page.route('**/api/products/suggestions?**', (route) => route.fulfill({ status,
    json: status === 503 ? failure('SERVICE_UNAVAILABLE') : success({ items: [{ id: '/invalid', name: keyword, type: '사케', price: 0 }] }) }))
  await page.goto('/')
  const input = homeSearchInput(page)
  const response = page.waitForResponse((reply) => new URL(reply.url()).pathname === '/api/products/suggestions')
  await input.fill(keyword)
  await (await response).finished()
  await expect(input).toHaveValue(keyword)
  await expect(suggestions(page)).toHaveCount(0)
  await input.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/products' && url.searchParams.get('q') === keyword)
  await expect(page.locator('.product-card')).toHaveCount(1)
})

test('홈 검색의 빈 입력·빈 결과는 기존 전체 보기와 검색 수정·Back으로 복구', async ({ page }) => {
  await page.goto('/')
  const home = () => page.getByRole('search', { name: '홈 상품 검색', exact: true })
  await home().getByLabel('상품 검색', { exact: true }).fill('   ')
  await home().getByRole('button', { name: '검색하기', exact: true }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/products' && !url.searchParams.has('q') && url.searchParams.get('page') === '1')
  await expect(page.locator('.product-card')).toHaveCount(2)
  await page.getByRole('link', { name: '홈', exact: true }).click()
  await home().getByLabel('상품 검색', { exact: true }).fill('없는 상품')
  await home().getByRole('button', { name: '검색하기', exact: true }).click()
  await expect(page.getByRole('heading', { name: '조건에 맞는 상품이 없습니다', exact: true })).toBeVisible()
  await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('없는 상품')
  await page.getByLabel('상품 검색', { exact: true }).fill('시험 사케'); await page.getByLabel('상품 검색', { exact: true }).press('Enter')
  await expect(page.locator('.product-card')).toHaveCount(1)
  await page.reload(); await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('시험 사케')
  await page.goBack(); await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('없는 상품')
  await expect(page.getByRole('heading', { name: '조건에 맞는 상품이 없습니다', exact: true })).toBeVisible()
})

test('홈 검색 실패 뒤 같은 검색어를 다시 입력하지 않고 명시 재시도', async ({ page, api }) => {
  api.catalogFailures = 1
  await page.goto('/')
  const search = page.getByRole('search', { name: '홈 상품 검색', exact: true })
  await search.getByLabel('상품 검색', { exact: true }).fill('시험 탁주'); await search.getByRole('button', { name: '검색하기', exact: true }).click()
  await expect(page.getByRole('heading', { name: '상품을 불러오지 못했습니다', exact: true })).toBeVisible()
  await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('시험 탁주')
  const url = page.url(); await page.getByRole('button', { name: '다시 시도', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(1); await expect(page).toHaveURL(url)
  expect(api.calls.filter((call) => call.path === '/products').map((call) => call.query)).toEqual(Array(2).fill({ q: '시험 탁주', sort: 'name', page: '1', size: '12' }))
})

test('상품 검색·상세·장바구니 저장과 비회원 주문 안내', async ({ page, api }) => {
  await page.goto('/products')
  await expect(page.getByRole('heading', { name: '전체 주류 둘러보기' })).toBeVisible()
  await page.getByLabel('상품 검색', { exact: true }).fill('시험 탁주')
  await page.getByRole('combobox', { name: /^주종/ }).selectOption('탁주')
  await page.getByRole('button', { name: '검색하기', exact: true }).click()
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === '시험 탁주' && url.searchParams.get('type') === '탁주')
  await expect(page.locator('.product-card')).toHaveCount(1)
  expect(api.calls).toContainEqual(expect.objectContaining({
    path: '/products', query: expect.objectContaining({ q: '시험 탁주', type: '탁주' }),
  }))
  await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
  await expect(page.getByRole('heading', { name: '시험 탁주', level: 1 })).toBeVisible()
  await expect(page.locator('.detail-media').getByText('상품 이미지 미등록', { exact: true })).toBeVisible()
  await expect.poll(() => page.locator('.detail-media').getByAltText('상품 이미지 미등록 — 기본 아이콘', { exact: true }).evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
  await page.getByRole('button', { name: '수량 늘리기' }).click()
  await page.getByRole('button', { name: '2개 장바구니에 담기' }).click()
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('heading', { name: '장바구니', exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량' })).toHaveValue('2')
  await page.getByRole('spinbutton', { name: '시험 탁주 수량' }).fill('3')
  await page.getByRole('spinbutton', { name: '시험 탁주 수량' }).press('Tab')
  await expect(page.getByRole('button', { name: '18,000원 주문하기' })).toBeVisible()
  await page.getByRole('spinbutton', { name: '시험 탁주 수량' }).fill('2')
  await page.getByRole('spinbutton', { name: '시험 탁주 수량' }).press('Tab')
  const cartUrl = '/cart?from=guest#main-content'
  await page.goto(cartUrl)
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량' })).toHaveValue('2')
  await page.getByLabel('테이블·요청 사항', { exact: true }).fill('창가 자리')
  await page.getByRole('button', { name: '12,000원 주문하기' }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === cartUrl)
  expect(api.calls.filter((call) => call.method === 'POST')).toEqual([])
  await page.getByLabel('아이디', { exact: true }).fill('member')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).press('Enter')
  await expect(page).toHaveURL(cartUrl)
  await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue('창가 자리')
  expect(api.calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual(['/auth/login'])
})

test('비회원의 보호 경로 진입은 원래 목적지를 보존해 로그인으로 이동', async ({ page }) => {
  await page.goto('/profile?from=browser-check')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/profile?from=browser-check')
  await expect(page.getByRole('heading', { name: '다시 만나 반가워요' })).toBeVisible()
})

test('일반 회원은 관리자 화면과 관리자 API에 접근하지 않음', async ({ page, api }) => {
  api.user = { id: 'browser-user', name: '검증회원', role: 'USER' }
  await page.goto('/admin')
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: '취향과 순간에 어울리는 한 잔' })).toBeVisible()
  await expect(page.getByRole('link', { name: '관리', exact: true })).toHaveCount(0)
  expect(api.calls.some((call) => call.path.startsWith('/admin/'))).toBe(false)
})

test('상품 API 실패 후 재시도로 목록을 복구', async ({ page, api }) => {
  api.catalogFailures = 1
  await page.goto('/products')
  await expect(page.getByRole('heading', { name: '상품을 불러오지 못했습니다' })).toBeVisible()
  await page.getByRole('button', { name: '다시 시도', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(2)
})

test('존재하지 않는 상품의 직접 링크는 구매 없이 404 복귀 안내를 표시', async ({ page }) => {
  await page.goto('/products/999')
  await expect(page.getByRole('heading', { name: '상품을 찾을 수 없습니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: /장바구니에 담기/ })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /시험 (탁주|사케)/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: '전체 주류 보기', exact: true })).toHaveAttribute('href', '/products')
})

test('진행 중 검색을 해제하면 최신 URL의 상품 요청과 결과를 보존', async ({ page, api }) => {
  let releaseOld
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  let oldRequested = false
  await page.route('**/api/products?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== '시험 탁주') return route.fallback()
    oldRequested = true
    await oldGate
    await route.fulfill({ json: success(pageOf([products[0]])) })
  })
  try {
    await page.goto('/products?q=시험%20탁주')
    await expect.poll(() => oldRequested).toBe(true)
    await page.getByRole('button', { name: '전체 해제', exact: true }).click()
    await expect(page).toHaveURL((url) => !url.searchParams.has('q'))
    await expect.poll(() => api.calls.some((call) => call.path === '/products' && !call.query.q)).toBe(true)
    await expect(page.locator('.product-card')).toHaveCount(2)
    const oldResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get('q') === '시험 탁주')
    releaseOld()
    await (await oldResponse).finished()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    await expect(page.getByRole('heading', { name: '시험 사케', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: '상품을 불러오지 못했습니다' })).toHaveCount(0)
  } finally {
    releaseOld()
  }
})

for (const draftField of ['q', 'type', 'sort']) {
  test(`상품 페이지 이동은 미제출 ${draftField} 대신 현재 URL의 검색 조건을 유지`, async ({ page, api }) => {
    api.catalog = Array.from({ length: 14 }, (_, index) => ({ ...products[0], id: 1100 + index, name: `시연 탁주 ${index + 1}` }))
    await page.goto('/products?type=탁주&q=시연&sort=name&page=1')
    await expect(page.locator('.product-card')).toHaveCount(12)
    if (draftField === 'q') await page.getByLabel('상품 검색', { exact: true }).fill('아직 제출하지 않은 검색')
    if (draftField === 'type') await page.getByRole('combobox', { name: /^주종/ }).selectOption('사케')
    if (draftField === 'sort') await page.getByRole('combobox', { name: /^정렬/ }).selectOption('priceDesc')
    const beforeNext = api.calls.length
    await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true }).click()
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === '시연' && url.searchParams.get('type') === '탁주' && url.searchParams.get('sort') === 'name' && url.searchParams.get('page') === '2')
    await expect(page.locator('.product-card')).toHaveCount(2)
    await expect(page.getByRole('heading', { name: '시연 탁주 13', exact: true })).toBeVisible()
    expect(api.calls.slice(beforeNext).filter((call) => call.path === '/products')).toEqual([
      expect.objectContaining({ method: 'GET', query: { type: '탁주', q: '시연', sort: 'name', page: '2', size: '12' } }),
    ])
    await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('시연')
    await expect(page.getByRole('combobox', { name: /^주종/ })).toHaveValue('탁주')
    await expect(page.getByRole('combobox', { name: /^정렬/ })).toHaveValue('name')
  })
}

test('다음 페이지의 검색 초안은 Enter 제출 때 첫 페이지에 적용하고 뒤로 가기는 이전 조건을 복원', async ({ page, api }) => {
  api.catalog = Array.from({ length: 14 }, (_, index) => ({ ...products[0], id: 1100 + index, name: `시연 탁주 ${index + 1}` }))
  api.catalog.push({ ...products[1], name: '새 조건 사케' })
  await page.goto('/products?type=탁주&q=시연&sort=name&page=2')
  await expect(page.locator('.product-card')).toHaveCount(2)
  await page.getByLabel('상품 검색', { exact: true }).fill('새 조건')
  await page.getByRole('combobox', { name: /^주종/ }).selectOption('사케')
  await page.getByRole('combobox', { name: /^정렬/ }).selectOption('priceDesc')
  await page.getByLabel('상품 검색', { exact: true }).press('Enter')
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === '새 조건' && url.searchParams.get('type') === '사케' && url.searchParams.get('sort') === 'priceDesc' && url.searchParams.get('page') === '1')
  await expect(page.getByRole('heading', { name: '새 조건 사케', exact: true })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === '시연' && url.searchParams.get('type') === '탁주' && url.searchParams.get('sort') === 'name' && url.searchParams.get('page') === '2')
  await expect(page.locator('.product-card')).toHaveCount(2)
  await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('시연')
  await page.getByRole('button', { name: '전체 해제', exact: true }).click()
  await expect(page).toHaveURL('/products?sort=name&page=1')
  await expect(page.locator('.product-card')).toHaveCount(12)
})

test('범위를 벗어난 이전 페이지의 늦은 응답은 명시적으로 제출한 새 검색을 덮지 않음', async ({ page, api }) => {
  api.catalog = Array.from({ length: 14 }, (_, index) => ({ ...products[0], id: 1100 + index, name: `시연 탁주 ${index + 1}` }))
  api.catalog.push({ ...products[1], name: '새 조건 사케' })
  let releaseOld
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  let oldRequested = false
  await page.route('**/api/products?**', async (route) => {
    const search = new URL(route.request().url()).searchParams
    if (search.get('page') !== '2' || search.get('q') !== '시연') return route.fallback()
    oldRequested = true
    await oldGate
    await route.fulfill({ json: success(pageOf(api.catalog.filter((item) => item.type === '탁주').slice(0, 12), 12, 2)) })
  })
  try {
    await page.goto('/products?type=탁주&q=시연&sort=name&page=1')
    await expect(page.locator('.product-card')).toHaveCount(12)
    await page.getByLabel('상품 검색', { exact: true }).fill('아직 제출하지 않은 검색')
    await page.getByRole('button', { name: '다음', exact: true }).click()
    await expect.poll(() => oldRequested).toBe(true)
    await page.getByLabel('상품 검색', { exact: true }).fill('새 조건')
    await page.getByRole('combobox', { name: /^주종/ }).selectOption('사케')
    await page.getByRole('button', { name: '검색하기', exact: true }).click()
    await expect(page.getByRole('heading', { name: '새 조건 사케', exact: true })).toBeVisible()
    const oldResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get('page') === '2')
    releaseOld()
    expect((await (await oldResponse).json()).data).toMatchObject({ page: 2, items: [], total: 12, totalPages: 1 })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    await expect(page.getByRole('heading', { name: '새 조건 사케', exact: true })).toBeVisible()
    await expect(page.locator('.product-card')).toHaveCount(1)
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === '새 조건' && url.searchParams.get('page') === '1')
    expect(api.calls.filter(({ path, query }) => path === '/products' && query.q === '시연').map(({ query }) => query.page)).toEqual(['1'])
  } finally {
    releaseOld()
  }
})

test('390px 기존 인기순 링크와 키보드 페이지 이동은 이름순과 적용 조건을 사용', async ({ page, api }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  api.catalog = Array.from({ length: 14 }, (_, index) => ({ ...products[0], id: 1100 + index, name: `시연 탁주 ${index + 1}` }))
  await page.goto('/products?type=탁주&q=시연&sort=popular&page=1')
  await expect(page.locator('.product-card')).toHaveCount(12)
  await expect(page.getByRole('combobox', { name: '정렬', exact: true })).toHaveValue('name')
  expect(api.calls.filter((call) => call.path === '/products').map((call) => call.query)).toEqual([{ type: '탁주', q: '시연', sort: 'name', page: '1', size: '12' }])
  await page.getByLabel('상품 검색', { exact: true }).fill('미제출')
  const next = page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true })
  await next.focus()
  await next.press('Enter')
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === '시연' && url.searchParams.get('type') === '탁주' && url.searchParams.get('sort') === 'name' && url.searchParams.get('page') === '2')
  await expect(page.locator('.product-card')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(page.getByRole('button', { name: '이전', exact: true })).toBeEnabled()
})

test('기본 검색 URL의 미제출 입력은 적용 칩 없이 명시적으로 초기화', async ({ page }) => {
  await page.goto('/products?sort=name&page=1')
  await expect(page.locator('.product-card')).toHaveCount(2)
  await page.getByLabel('상품 검색', { exact: true }).fill('아직 제출하지 않은 검색어')
  await expect(page.getByLabel('적용된 필터', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '입력 초기화', exact: true }).click()
  await expect(page).toHaveURL('/products?sort=name&page=1')
  await expect(page.getByLabel('상품 검색', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('적용된 필터', { exact: true })).toHaveCount(0)
  await expect(page.locator('.product-card')).toHaveCount(2)
})

test('상세 조회 중 다른 상품으로 이동하면 이전 실패를 새 상세에 표시하지 않음', async ({ page }) => {
  let releaseOld
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  let oldRequested = false
  await page.route('**/api/products/901', async (route) => {
    oldRequested = true
    await oldGate
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await page.goto('/products')
    await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
    await expect.poll(() => oldRequested).toBe(true)
    await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
    await page.getByRole('link', { name: '시험 사케', exact: true }).click()
    await expect(page.getByRole('heading', { name: '시험 사케', level: 1 })).toBeVisible()
    const oldResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/products/901')
    releaseOld()
    await (await oldResponse).finished()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    await expect(page.getByRole('heading', { name: '시험 사케', level: 1 })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    releaseOld()
  }
})

test('세션 조회 장애는 비로그인으로 오인하지 않고 재시도로 복원', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.sessionFailures = 1
  await page.goto('/profile')
  await expect(page.getByRole('heading', { name: '로그인 상태를 확인하지 못했습니다' })).toBeVisible()
  await expect(page).toHaveURL('/profile')
  const header = page.getByRole('banner')
  await expect(header.getByRole('link', { name: '로그인', exact: true })).toHaveCount(0)
  await header.getByRole('button', { name: '로그인 다시 확인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록' })).toBeVisible()
})

test('가입·중복 확인·로그인 복귀와 계정 전환 시 비공개 캐시 분리', async ({ page, api }) => {
  await page.goto('/account?redirect=/profile')
  const modes = page.getByRole('group', { name: '계정 메뉴', exact: true })
  const loginMode = modes.getByRole('button', { name: '로그인', exact: true })
  const joinMode = modes.getByRole('button', { name: '회원가입', exact: true })
  await expect(loginMode).toHaveAttribute('aria-pressed', 'true')
  await joinMode.click()
  await expect(joinMode).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel(/^아이디/).fill('new-member')
  await page.getByRole('button', { name: '중복 확인', exact: true }).click()
  await expect(page.getByText('사용할 수 있는 아이디입니다.')).toBeVisible()
  await page.getByLabel('이름', { exact: true }).fill('신규회원')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
  await expect(page.getByRole('heading', { name: '신규회원님의 취향 기록' })).toBeVisible()
  await page.getByRole('button', { name: '로그아웃', exact: true }).click()
  await page.getByRole('link', { name: '로그인', exact: true }).click()
  await page.getByLabel(/^아이디/).fill('other')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '다른회원님의 취향 기록' })).toBeVisible()
  await expect(page.getByText('신규회원님의 취향 기록')).toHaveCount(0)
  expect(api.calls.filter((call) => call.path === '/users').map((call) => call.body.id)).toEqual(['new-member'])
  expect(api.calls.some((call) => call.path === '/users/other/orders')).toBe(true)
})

test('데모 주문 실패는 장바구니를 보존하고 성공 후 서버 스냅샷 금액을 표시', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.orderFailures = 1
  await page.goto('/products/901')
  await page.getByRole('button', { name: '1개 장바구니에 담기' }).click()
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await page.getByLabel('주문 방식').selectOption('TAKEOUT')
  await expect(page.getByText('시연용 주문입니다. 실제 결제와 매장 수령은 지원하지 않습니다.', { exact: false })).toBeVisible()
  await expect(page.getByText(/찾아갈 수 있어요/)).toHaveCount(0)
  await page.getByLabel('주문 방식').selectOption('OFFLINE')
  await expect(page.getByLabel('테이블·요청 사항')).toHaveAttribute('maxlength', '20')
  await page.getByLabel('테이블·요청 사항').fill('3번 테이블')
  await page.getByRole('button', { name: '6,000원 주문하기' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량' })).toHaveValue('1')
  await page.getByRole('button', { name: '6,000원 주문하기' }).click()
  await expect(page).toHaveURL('/profile')
  await expect(page.locator('.order-total')).toHaveText('6,000원')
  await expect(page.getByText('주문 당시 금액', { exact: true })).toBeVisible()
  expect(api.orders).toHaveLength(1)
  expect(api.calls.filter((call) => call.path === '/orders' && call.method === 'POST').every((call) => call.body.orderType === 'OFFLINE' && call.body.orderTable === '3번 테이블')).toBe(true)
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('heading', { name: '장바구니가 비어 있습니다' })).toBeVisible()
})

for (const status of [200, 503]) test(`늦은 로그아웃 ${status} 뒤에도 새 공개 검색과 수정 중인 입력을 보존`, async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release, started = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/auth/logout', async (route) => {
    started = true
    await gate
    if (status === 200) await route.fallback()
    else await route.fulfill({ status, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await page.goto('/profile')
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect.poll(() => started).toBe(true)
    await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
    const input = page.getByLabel('상품 검색', { exact: true })
    await input.fill('시험')
    await page.getByRole('combobox', { name: '주종', exact: true }).selectOption('탁주')
    await input.press('Enter')
    await expect(page).toHaveURL((url) => url.pathname === '/products' && url.searchParams.get('q') === '시험' && url.searchParams.get('type') === '탁주')
    await expect(page.locator('.product-card')).toHaveCount(1)
    const destination = page.url()
    await input.fill('아직 바꾸는 검색어')
    await openCatalogFilters(page)
    await page.getByLabel('최대 가격(원)', { exact: true }).fill('9000')
    const response = page.waitForResponse((reply) => new URL(reply.url()).pathname === '/api/auth/logout')
    release()
    await (await response).finished()
    if (status === 200) {
      await expect(page.getByText('로그아웃되었습니다.', { exact: true })).toBeVisible()
      await expect(page.locator('.user-name')).toHaveCount(0)
    } else {
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(page.locator('.user-name')).toHaveText('시험회원님')
    }
    await expect(page).toHaveURL(destination)
    await expect(input).toHaveValue('아직 바꾸는 검색어')
    await expect(page.getByLabel('최대 가격(원)', { exact: true })).toHaveValue('9000')
    await expect(page.getByLabel('적용된 필터', { exact: true })).toContainText('검색: 시험')
  } finally { release() }
})

for (const width of [1280, 390]) {
  test(`로그아웃 대기 중 주문을 막고 새 로그인까지 장바구니를 보존 ${width}px`, async ({ page, api }, info) => {
    api.user = api.users.find((user) => user.id === 'member')
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(() => {
      const fetch = window.fetch.bind(window)
      window.checkoutPostCount = 0
      window.fetch = (input, init) => {
        if (typeof input === 'string' && new URL(input, location.href).pathname === '/api/orders' && init?.method === 'POST') window.checkoutPostCount += 1
        return fetch(input, init)
      }
    })
    let logoutStarted = false, releaseLogout
    const logoutGate = new Promise((resolve) => { releaseLogout = resolve })
    await page.route('**/api/auth/logout', async (route) => {
      logoutStarted = true
      await logoutGate
      await route.fallback()
    })
    const cartLink = page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ })
    const menu = page.getByRole('button', { name: '메뉴 열기', exact: true })
    const goToCart = async () => {
      if (width === 390) await menu.click()
      await cartLink.click()
      await expect(page).toHaveURL('/cart')
    }
    const note = page.getByLabel('테이블·요청 사항', { exact: true })
    const submit = page.getByRole('button', { name: '6,000원 주문하기', exact: true })
    try {
      await page.goto('/products/901')
      await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
      await goToCart()
      await page.getByLabel('주문 방식', { exact: true }).selectOption('OFFLINE')
      await note.fill('3번 테이블')
      if (width === 390) await menu.click()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await expect.poll(() => logoutStarted).toBe(true)
      if (width === 390) await menu.click()
      const disabled = await submit.isDisabled()
      await note.press('Enter')
      const posts = await page.evaluate(() => window.checkoutPostCount)
      await info.attach('checkout-during-logout.json', { body: JSON.stringify({ width, disabled, posts }), contentType: 'application/json' })
      expect({ disabled, posts }).toEqual({ disabled: true, posts: 0 })
      await page.locator('.checkout-form').evaluate((form) => form.requestSubmit())
      expect(await page.evaluate(() => window.checkoutPostCount)).toBe(0)
      await expect(page.locator('.checkout-form').getByRole('status')).toHaveText('로그인 상태를 확인하는 동안 주문을 기다려 주세요.')
      await expect(note).toHaveValue('3번 테이블')
      releaseLogout()
      await expect(page).toHaveURL('/')
      await goToCart()
      await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('1')
      await expect(page.getByLabel('주문 방식', { exact: true })).toHaveValue('OFFLINE')
      await expect(note).toHaveValue('3번 테이블')
      await submit.click()
      await page.getByLabel('아이디', { exact: true }).fill('other')
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.getByLabel('비밀번호', { exact: true }).press('Enter')
      await expect(page).toHaveURL('/cart')
      await expect(note).toHaveValue('3번 테이블')
      await submit.click()
      await expect(page).toHaveURL('/profile')
      await expect(page.getByText('주문 당시 금액', { exact: true })).toBeVisible()
      expect(api.calls.filter((call) => call.path === '/orders' && call.method === 'POST').map((call) => call.body)).toEqual([
        { userId: 'other', orderType: 'OFFLINE', orderTable: '3번 테이블', details: [{ productId: 901, quantity: 1 }] },
      ])
    } finally { releaseLogout() }
  })
}

test('장바구니 세션 조회 장애는 로그인 이동 없이 입력을 보존하고 재조회로 복구', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.sessionFailures = 1
  await page.addInitScript((product) => localStorage.setItem('pubburi-cart', JSON.stringify([{ product, quantity: 2 }])), products[0])
  await page.goto('/cart')
  const note = page.getByLabel('테이블·요청 사항', { exact: true })
  const submit = page.getByRole('button', { name: '12,000원 주문하기', exact: true })
  await expect(page.getByText('로그인 상태를 확인하지 못했습니다. 장바구니와 요청 사항은 유지됩니다.', { exact: true })).toBeVisible()
  await page.getByLabel('주문 방식', { exact: true }).selectOption('OFFLINE')
  await note.fill('재시도할 요청')
  await expect(submit).toBeDisabled()
  await page.locator('.checkout-form').evaluate((form) => form.requestSubmit())
  await expect(page).toHaveURL('/cart')
  const retry = page.getByRole('button', { name: '로그인 상태 다시 확인', exact: true })
  await retry.focus(); await retry.press('Enter')
  await expect(submit).toBeEnabled()
  await expect(note).toHaveValue('재시도할 요청')
  await expect(page.getByLabel('주문 방식', { exact: true })).toHaveValue('OFFLINE')
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('2')
  expect(api.calls.filter((call) => call.path === '/auth/me')).toHaveLength(2)
  expect(api.calls.filter((call) => call.method === 'POST')).toEqual([])
})

test('기기 카트 미지원 복귀 뒤 불확실 로그아웃도 권위 재확인 전에는 주문하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.addInitScript((product) => localStorage.setItem('pubburi-cart', JSON.stringify([{ product, quantity: 2 }])), products[0])
  await page.goto('/cart'); const submit = page.getByRole('button', { name: '12,000원 주문하기', exact: true }); await expect(submit).toBeEnabled()
  await page.route('**/api/auth/logout', async (route) => { api.user = null; await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }) })
  await page.getByRole('button', { name: '로그아웃', exact: true }).click(); await expect(page.getByRole('alert')).toBeVisible(); await expect(submit).toBeDisabled()
  await page.locator('.checkout-form').evaluate((form) => form.requestSubmit()); expect(api.calls.filter((call) => call.path === '/orders' && call.method === 'POST')).toEqual([])
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('2')
})

test('브라우저 보관이 막혀도 담기와 성공 주문은 유지하고 보관 제약만 안내', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'pubburi-cart') throw new DOMException('blocked test storage', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await page.goto('/products/901')
  await page.getByRole('button', { name: '1개 장바구니에 담기' }).click()
  await expect(page.getByText('장바구니 보관 제한', { exact: true })).toBeVisible()
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량' })).toHaveValue('1')
  await page.getByRole('button', { name: '6,000원 주문하기' }).click()
  await expect(page).toHaveURL('/profile')
  await expect(page.getByText('주문이 접수되었습니다.', { exact: true })).toBeVisible()
  await expect(page.getByText('장바구니 보관 제한', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(api.orders).toHaveLength(1)
  expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/orders')).toHaveLength(1)
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('heading', { name: '장바구니가 비어 있습니다' })).toBeVisible()
})

test('localStorage 접근 자체가 차단돼도 앱과 메모리 장바구니는 동작', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied test storage', 'SecurityError') } })
  })
  await page.goto('/products')
  await expect(page.locator('.product-card')).toHaveCount(2)
  await expect(page.getByText('장바구니 보관 제한', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '빠른 담기', exact: true }).first().click()
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량' })).toHaveValue('1')
})

test('회원 후기를 등록·수정·확인 후 삭제', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/products/901')
  await page.getByLabel('후기', { exact: true }).fill('처음 남긴 후기')
  await page.getByRole('button', { name: '후기 등록', exact: true }).click()
  await expect(page.locator('.comment-row > p')).toHaveText('처음 남긴 후기')
  await expect(page.getByLabel('후기', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: '수정', exact: true }).click()
  await page.getByLabel('후기 내용', { exact: true }).fill('수정한 후기')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.locator('.comment-row > p')).toHaveText('수정한 후기')
  await page.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(page.getByRole('heading', { name: '아직 등록된 후기가 없습니다' })).toBeVisible()
  expect(api.reviews).toEqual([])
})

test('후기 등록 응답은 제출 뒤 새로 입력한 초안을 지우지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submissions = []
  await page.route('**/api/comments', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    submissions.push(route.request().postDataJSON())
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/products/901')
    const form = page.locator('.comment-form')
    await form.getByLabel('후기', { exact: true }).fill('먼저 제출한 후기')
    await form.getByRole('button', { name: '후기 등록', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await expect(form.getByRole('button', { name: '후기 등록', exact: true })).toBeDisabled()
    await form.getByLabel('후기', { exact: true }).fill('다음 후기 초안')
    await form.getByRole('combobox', { name: /^평점/ }).selectOption('2')
    release()
    await expect(page.locator('.notice.success[role="status"]')).toContainText('후기가 등록되었습니다.')
    await expect(form.getByLabel('후기', { exact: true })).toHaveValue('다음 후기 초안')
    await expect(form.getByRole('combobox', { name: /^평점/ })).toHaveValue('2')
    await expect(page.locator('.comment-row > p')).toHaveText('먼저 제출한 후기')
    expect(submissions).toEqual([{ productId: 901, rating: 5, comment: '먼저 제출한 후기' }])
  } finally {
    release()
  }
})

for (const nextReview of [{ name: '같은', id: 11 }, { name: '다른', id: 12 }]) {
  test(`이전 저장 완료는 취소 뒤 다시 연 ${nextReview.name} 후기 편집을 닫지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    api.reviews = [
      { id: 11, productId: 901, userId: 'member', rating: 4, comment: '첫 번째 원문' },
      { id: 12, productId: 901, userId: 'member', rating: 3, comment: '두 번째 원문' },
    ]
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const submissions = []
    await page.route('**/api/comments/11', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      submissions.push(route.request().postDataJSON())
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/products/901')
      await page.locator('.comment-row').filter({ hasText: '첫 번째 원문' }).getByRole('button', { name: '수정', exact: true }).click()
      await page.getByLabel('후기 내용', { exact: true }).fill('저장할 수정 본문')
      await page.getByRole('button', { name: '저장', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(1)
      await page.locator('.comment-edit-form').getByRole('button', { name: '취소', exact: true }).click()
      const nextOriginal = nextReview.id === 11 ? '첫 번째 원문' : '두 번째 원문'
      await page.locator('.comment-row').filter({ hasText: nextOriginal }).getByRole('button', { name: '수정', exact: true }).click()
      // Re-entering identical content is still a new editing session.
      await page.getByLabel('후기 내용', { exact: true }).fill('저장할 수정 본문')
      await page.locator('.comment-edit-form').getByRole('combobox', { name: /^평점/ }).selectOption('4')
      release()
      await expect(page.locator('.notice.success[role="status"]')).toContainText('후기가 수정되었습니다.')
      await expect(page.getByLabel('후기 내용', { exact: true })).toHaveValue('저장할 수정 본문')
      await expect(page.locator('.comment-edit-form').getByRole('combobox', { name: /^평점/ })).toHaveValue('4')
      await expect(page.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
      expect(api.reviews.find((review) => review.id === 11).comment).toBe('저장할 수정 본문')
      expect(api.reviews.find((review) => review.id === 12).comment).toBe('두 번째 원문')
      expect(submissions).toEqual([{ rating: 4, comment: '저장할 수정 본문' }])
    } finally {
      release()
    }
  })
}

test('후기 수정 응답은 저장 대기 중 계속 편집한 내용을 지우지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.reviews = [{ id: 11, productId: 901, userId: 'member', rating: 4, comment: '원래 후기' }]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submissions = []
  await page.route('**/api/comments/11', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    submissions.push(route.request().postDataJSON())
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/products/901')
    await page.getByRole('button', { name: '수정', exact: true }).click()
    await page.getByLabel('후기 내용', { exact: true }).fill('먼저 저장할 본문')
    await page.getByRole('button', { name: '저장', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await page.getByLabel('후기 내용', { exact: true }).fill('아직 저장하지 않은 수정')
    release()
    await expect(page.locator('.notice.success[role="status"]')).toContainText('후기가 수정되었습니다.')
    await expect(page.getByLabel('후기 내용', { exact: true })).toHaveValue('아직 저장하지 않은 수정')
    await expect(page.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
    expect(api.reviews[0].comment).toBe('먼저 저장할 본문')
    expect(submissions).toEqual([{ rating: 4, comment: '먼저 저장할 본문' }])
  } finally {
    release()
  }
})

test('후기 등록 거절 뒤 초안을 유지하고 명시적 재제출만 전송', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submissions = []
  await page.route('**/api/comments', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    submissions.push(route.request().postDataJSON())
    if (submissions.length !== 1) return route.fallback()
    await gate
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await page.goto('/products/901')
    const form = page.locator('.comment-form')
    await form.getByLabel('후기', { exact: true }).fill('처음 제출한 본문')
    await form.getByRole('button', { name: '후기 등록', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await form.getByLabel('후기', { exact: true }).fill('다시 제출할 초안')
    release()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(form.getByLabel('후기', { exact: true })).toHaveValue('다시 제출할 초안')
    await expect(form.getByRole('button', { name: '후기 등록', exact: true })).toBeEnabled()
    expect(api.reviews).toEqual([])
    expect(submissions).toHaveLength(1)
    await form.getByRole('button', { name: '후기 등록', exact: true }).click()
    await expect(page.locator('.comment-row > p')).toHaveText('다시 제출할 초안')
    await expect(form.getByLabel('후기', { exact: true })).toHaveValue('')
    expect(submissions.map((body) => body.comment)).toEqual(['처음 제출한 본문', '다시 제출할 초안'])
    expect(api.reviews).toHaveLength(1)
  } finally {
    release()
  }
})

test('관리자 상품·매장 등록 편집 삭제와 현재 탭 갱신', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: '상품 관리', exact: true })).toBeVisible()
  await page.getByLabel('상품명', { exact: true }).fill('검증 추가상품')
  await page.locator('.admin-form').getByLabel('주종', { exact: true }).selectOption('탁주')
  await page.getByLabel('가격', { exact: true }).fill('7000')
  await page.getByLabel('이미지 파일명', { exact: true }).fill('takju1.webp')
  await page.getByLabel('도수', { exact: true }).fill('0')
  await page.getByRole('button', { name: '상품 등록', exact: true }).click()
  const productRow = page.locator('.table-row').filter({ hasText: '검증 추가상품' })
  await expect(productRow).toBeVisible()
  expect(api.catalog.find((product) => product.name === '검증 추가상품').abv).toBe(0)
  await productRow.getByRole('button', { name: '편집', exact: true }).click()
  await expect(page.getByLabel('도수', { exact: true })).toHaveValue('0')
  await page.getByLabel('가격', { exact: true }).fill('7500')
  await page.getByRole('button', { name: '변경 저장', exact: true }).click()
  await expect(productRow).toContainText('7,500원')
  await productRow.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(productRow).toHaveCount(0)
  await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '매장', exact: true }).click()
  await page.getByLabel('매장명', { exact: true }).fill('검증 매장')
  await page.getByLabel('위도', { exact: true }).fill('37.5')
  await page.getByLabel('경도', { exact: true }).fill('127.1')
  await page.getByRole('button', { name: '매장 등록', exact: true }).click()
  const marketRow = page.locator('.table-row').filter({ hasText: '검증 매장' })
  await marketRow.getByRole('button', { name: '편집', exact: true }).click()
  await page.getByLabel('매장명', { exact: true }).fill('수정 매장')
  await page.getByRole('button', { name: '변경 저장', exact: true }).click()
  const updated = page.locator('.table-row').filter({ hasText: '수정 매장' })
  await updated.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(updated).toHaveCount(0)
  const before = api.calls.filter((call) => call.method === 'GET' && call.path === '/markets').length
  await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
  await expect.poll(() => api.calls.filter((call) => call.method === 'GET' && call.path === '/markets').length).toBe(before + 1)
  expect(api.calls.some((call) => call.path === '/admin/orders')).toBe(false)
})

test('관리자가 미확인·빈 태그·출처를 구분해 상품 특성을 저장하고 모두 지움', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin')
  expect(api.calls.some((call) => call.path.endsWith('/features'))).toBe(false)
  const trigger = page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true })
  await trigger.click()
  let form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
  await expect(form.getByLabel('용량 (mL)', { exact: true })).toHaveValue('')
  await expect(form.getByLabel('맛 태그 확인 상태')).toHaveValue('unknown')
  await expect(form.getByLabel('향 태그 확인 상태')).toHaveValue('unknown')
  await form.getByLabel('맛 태그 확인 상태').selectOption('empty')
  await form.getByRole('button', { name: '특성 저장', exact: true }).click()
  expect(await form.getByLabel('출처명', { exact: true }).evaluate((input) => input.validity.valueMissing)).toBe(true)
  expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  await form.getByLabel('용량 (mL)', { exact: true }).fill('750')
  await form.getByLabel('상품 설명', { exact: true }).fill('직접 작성한 기술 검증 설명')
  await form.getByLabel('향 태그 확인 상태').selectOption('tags')
  await form.getByLabel('향 태그 1', { exact: true }).fill('SWEET')
  await form.getByRole('button', { name: '향 태그 추가', exact: true }).click()
  await form.getByLabel('향 태그 2', { exact: true }).fill('Floral')
  await form.getByRole('button', { name: '향 태그 추가', exact: true }).click()
  await form.getByRole('button', { name: '향 태그 3 삭제', exact: true }).click()
  await form.getByLabel('출처명', { exact: true }).fill('자체 작성 검증 표본')
  await form.getByLabel('출처 URL', { exact: true }).fill('https://example.com/fixture')
  await form.getByLabel('공개 검수 메모', { exact: true }).fill('기술 검증값이며 실제 주류 속성 아님')
  await expect(form.getByText(/공개되는 내용이므로/)).toBeVisible()
  await form.getByRole('button', { name: '특성 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('시험 탁주 특성이 저장되었습니다.')
  await expect(form.getByLabel('향 태그 1', { exact: true })).toHaveValue('floral')
  await expect(form.getByLabel('향 태그 2', { exact: true })).toHaveValue('sweet')
  expect(api.features[901]).toEqual({ productId: 901, volumeMl: 750, description: '직접 작성한 기술 검증 설명', tasteTags: [], aromaTags: ['floral', 'sweet'], sourceName: '자체 작성 검증 표본', sourceUrl: 'https://example.com/fixture', sourceNote: '기술 검증값이며 실제 주류 속성 아님' })
  expect(api.catalog).toEqual(products)
  const writes = api.calls.filter((call) => call.method === 'PUT')
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ path: '/admin/products/901/features', body: { volumeMl: 750, tasteTags: [], aromaTags: ['SWEET', 'Floral'] } })
  expect(Object.keys(writes[0].body)).toHaveLength(7)
  await page.getByRole('button', { name: '특성 편집 닫기', exact: true }).click()
  await expect(trigger).toBeFocused()
  await trigger.click()
  form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
  await expect(form.getByLabel('맛 태그 확인 상태')).toHaveValue('empty')
  await expect(form.getByLabel('향 태그 확인 상태')).toHaveValue('tags')
  await form.getByRole('button', { name: '모두 미확인으로', exact: true }).click()
  expect(api.features[901].volumeMl).toBe(750)
  await form.getByRole('button', { name: '특성 저장', exact: true }).click()
  await expect.poll(() => api.features[901]).toEqual(unknownFeatures(901))
  expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

for (const width of [390, 1440]) test(`상품 특성 저장401은 관리자 입력을 숨기고 재로그인 뒤 명시적으로만 저장 ${width}px`, async ({ page, api }) => {
  await page.setViewportSize({ width, height: 900 })
  api.user = api.users.find((user) => user.id === 'admin')
  const original = { ...unknownFeatures(901), volumeMl: 500, description: '기존 검수 설명', tasteTags: ['grain'], sourceName: '자체 작성 검수 표본' }
  api.features[901] = structuredClone(original)
  let writes = 0
  await page.route('**/api/admin/products/901/features', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes++
    if (!api.user) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    await route.fallback()
  })
  const target = '/admin?tab=products&page=1&return=feature-recovery'
  await page.goto(target)
  const trigger = page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true })
  await trigger.click()
  let form = page.getByRole('form', { name: '시험 탁주 상품 특성', exact: true })
  await form.getByLabel('상품 설명', { exact: true }).fill('아직 저장하지 않은 특성 초안')
  api.user = null
  await form.getByRole('button', { name: '특성 저장', exact: true }).press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === target)
  await expect(page.locator('.admin-table')).toHaveCount(0)
  await expect(page.locator('.feature-editor')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '시험 탁주 특성이 저장되었습니다.' })).toHaveCount(0)
  expect(writes).toBe(1)
  expect(api.features[901]).toEqual(original)
  await loginAdminRecovery(page)
  await expect(page).toHaveURL(target)
  await expect(trigger).toBeVisible()
  await expect(page.locator('.feature-editor')).toHaveCount(0)
  expect(writes).toBe(1)
  await trigger.click()
  form = page.getByRole('form', { name: '시험 탁주 상품 특성', exact: true })
  await expect(form.getByLabel('상품 설명', { exact: true })).toHaveValue(original.description)
  await expect(form.getByLabel('용량 (mL)', { exact: true })).toHaveValue('500')
  await expect(form.getByLabel('맛 태그 1', { exact: true })).toHaveValue('grain')
  await form.getByLabel('상품 설명', { exact: true }).fill('재로그인 후 명시 저장한 설명')
  await form.getByRole('button', { name: '특성 저장', exact: true }).press('Enter')
  await expect(page.getByRole('status')).toContainText('시험 탁주 특성이 저장되었습니다.')
  expect(writes).toBe(2)
  expect(api.features[901]).toEqual({ ...original, description: '재로그인 후 명시 저장한 설명' })
})

for (const nextAdmin of ['admin', 'admin-other']) for (const status of [200, 401]) {
  test(`이전 특성 저장${status}은 ${nextAdmin} 새 인증 세대의 편집과 안내를 바꾸지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.users.push({ id: 'admin-other', name: '다른 관리자', role: 'ADMIN', stamps: 0 })
    const original = { ...unknownFeatures(901), volumeMl: 500, description: '초기 서버의 검수 설명', sourceName: '자체 작성 검수 표본' }
    api.features[901] = structuredClone(original)
    let release, started = false, delivered = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/admin/products/901/features', async (route) => {
      const saved = { productId: 901, ...route.request().postDataJSON() }
      started = true
      await gate
      await route.fulfill({ status, json: status === 200 ? success(saved) : failure('UNAUTHORIZED') })
      delivered = true
    })
    try {
      await page.goto('/admin?tab=orders&page=1')
      await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '상품', exact: true }).click()
      await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
      const old = page.getByRole('form', { name: '시험 탁주 상품 특성', exact: true })
      await old.getByLabel('상품 설명', { exact: true }).fill('이전 인증에서 제출한 설명')
      await old.getByLabel('출처명', { exact: true }).fill('자체 작성 검수 표본')
      await old.getByRole('button', { name: '특성 저장', exact: true }).click()
      await expect.poll(() => started).toBe(true)
      await page.goBack()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await loginAdminRecovery(page, nextAdmin)
      await expect(page.getByRole('heading', { name: (nextAdmin === 'admin' ? '관리회원' : '다른 관리자') + '님의 취향 기록', exact: true })).toBeVisible()
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '관리', exact: true }).click()
      const sameId = nextAdmin === 'admin'
      const trigger = page.locator('.table-row').filter({ hasText: sameId ? '시험 탁주' : '시험 사케' }).getByRole('button', { name: '특성 편집', exact: true })
      const current = page.getByRole('form', { name: `${sameId ? '시험 탁주' : '시험 사케'} 상품 특성`, exact: true })
      if (sameId) {
        await expect(trigger).toBeDisabled()
        await expect(page.locator('.feature-editor')).toHaveCount(0)
      } else {
        await trigger.click()
        await current.getByLabel('상품 설명', { exact: true }).fill('새 인증에서 편집하는 설명')
      }
      const reads = api.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/features')).length
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: '시험 탁주 특성이 저장되었습니다.' })).toHaveCount(0)
      expect(api.user.id).toBe(nextAdmin)
      expect(api.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/features'))).toHaveLength(reads)
      if (sameId) {
        await expect(trigger).toBeEnabled()
        await trigger.click()
        await expect(current.getByLabel('상품 설명', { exact: true })).toHaveValue(original.description)
        await expect(current.getByLabel('용량 (mL)', { exact: true })).toHaveValue('500')
        expect(api.calls.filter((call) => call.method === 'GET' && call.path === '/products/901/features')).toHaveLength(2)
        await current.getByLabel('상품 설명', { exact: true }).fill('새 인증에서 편집하는 설명')
      }
      await expect(current.getByLabel('상품 설명', { exact: true })).toHaveValue('새 인증에서 편집하는 설명')
      await expect(current.getByRole('button', { name: '특성 저장', exact: true })).toBeEnabled()
      expect(api.features[901]).toEqual(original)
    } finally { release() }
  })
}

test('특성 조회·권한·필드 오류는 빈 저장으로 숨기지 않고 초안을 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let reads = 0
  let writes = 0
  await page.route('**/api/products/901/features', async (route) => {
    reads += 1
    if (reads === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.route('**/api/admin/products/901/features', async (route) => {
    writes += 1
    if (writes === 1) return route.fulfill({ status: 403, json: failure('FORBIDDEN') })
    if (writes === 2) return route.fulfill({ status: 400, json: { data: null, message: null, error: { code: 'VALIDATION_FAILED', message: 'invalid', fields: { sourceName: '출처를 다시 확인해 주세요.' } } } })
    await route.fallback()
  })
  await page.goto('/admin')
  await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
  await expect(page.getByRole('heading', { name: '상품 특성을 불러오지 못했습니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: '특성 저장', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '특성 다시 불러오기', exact: true }).click()
  const form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
  await form.getByLabel('상품 설명', { exact: true }).fill('오류 뒤에도 보존할 설명')
  await form.getByLabel('출처명', { exact: true }).fill('직접 검증 표본')
  for (const message of ['이 작업을 수행할 권한이 없습니다.', '출처를 다시 확인해 주세요.']) {
    await form.getByRole('button', { name: '특성 저장', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(form.getByLabel('상품 설명', { exact: true })).toHaveValue('오류 뒤에도 보존할 설명')
    await expect(form.getByLabel('출처명', { exact: true })).toHaveValue('직접 검증 표본')
    expect(api.features[901]).toBeUndefined()
  }
  await form.getByRole('button', { name: '특성 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('시험 탁주 특성이 저장되었습니다.')
  expect(writes).toBe(3)
})

for (const width of [390, 1440]) test(`상품 특성의 출처 URL 오류는 ${width}px에서 입력을 보존하고 해당 필드로 복귀`, async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  const original = { ...unknownFeatures(901), tasteTags: [], sourceName: '직접 검수한 자료' }
  api.features[901] = structuredClone(original)
  const writes = () => api.calls.filter((call) => call.method === 'PUT' && call.path === '/admin/products/901/features')
  await page.setViewportSize({ width, height: 844 })
  await page.goto('/admin')
  await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).press('Enter')
  const form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
  const description = form.getByLabel('상품 설명', { exact: true })
  const source = form.getByLabel('출처 URL', { exact: true })
  const save = form.getByRole('button', { name: '특성 저장', exact: true })
  const error = form.getByRole('alert')
  await description.fill('수정 중인 검수 설명')
  await source.fill('relative/source')
  expect(await source.evaluate((input) => input.validity.typeMismatch)).toBe(true)
  await save.press('Enter')
  await expect(source).toBeFocused()
  await expect(error).toHaveCount(0)
  expect(writes()).toHaveLength(0)

  await source.fill('ftp://example.test/facts')
  expect(await source.evaluate((input) => input.validity.valid)).toBe(true)
  await save.press('Enter')
  await expect(source).toBeFocused()
  await expect(source).toBeInViewport({ ratio: 1 })
  await expect(source).toHaveAttribute('aria-invalid', 'true')
  await expect(source).toHaveValue('ftp://example.test/facts')
  await expect(error).toHaveText('출처 URL은 계정 정보 없는 http 또는 https 주소로 입력해 주세요.')
  await expect(source).toHaveAccessibleDescription('출처 URL은 계정 정보 없는 http 또는 https 주소로 입력해 주세요.')
  await expect(description).toHaveValue('수정 중인 검수 설명')
  await expect(form.getByLabel('맛 태그 확인 상태')).toHaveValue('empty')
  await expect(form.getByLabel('출처명', { exact: true })).toHaveValue(original.sourceName)
  expect(writes()).toHaveLength(0)
  expect(api.features[901]).toEqual(original)

  await source.fill('https://example.test/facts')
  await expect(source).not.toHaveAttribute('aria-invalid')
  await expect(source).not.toHaveAttribute('aria-describedby')
  await expect(error).toHaveCount(0)
  await save.press('Enter')
  await expect(page.getByRole('status').filter({ hasText: '시험 탁주 특성이 저장되었습니다.' })).toBeVisible()
  const { productId, ...expected } = { ...original, description: '수정 중인 검수 설명', sourceUrl: 'https://example.test/facts' }
  expect(writes().map(({ body }) => body)).toEqual([expected])
  expect(api.features[productId]).toEqual({ productId, ...expected })
})

test('특성 조회 중 다른 상품을 열면 이전 오류가 새 초안을 덮지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let received = 0
  await page.route('**/api/products/901/features', async (route) => {
    received += 1
    await gate
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await page.goto('/admin')
    await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
    await expect.poll(() => received).toBe(1)
    await page.locator('.table-row').filter({ hasText: '시험 사케' }).getByRole('button', { name: '특성 편집', exact: true }).click()
    const form = page.getByRole('form', { name: '시험 사케 상품 특성' })
    await form.getByLabel('상품 설명', { exact: true }).fill('다른 상품 초안')
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/products/901/features')
    release()
    await (await response).finished()
    await expect(form.getByLabel('상품 설명', { exact: true })).toHaveValue('다른 상품 초안')
    await expect(page.getByRole('heading', { name: '상품 특성을 불러오지 못했습니다' })).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
  } finally {
    release()
  }
})

test('편집 중 네트워크가 다시 연결돼도 상품 특성 초안을 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let featureReads = 0
  await page.route('**/api/products/901/features', async (route) => {
    featureReads += 1
    if (featureReads > 1) await gate
    await route.fallback()
  })
  try {
    await page.goto('/admin')
    await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
    const form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
    await form.getByLabel('상품 설명', { exact: true }).fill('연결이 바뀌어도 남을 초안')
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    const listResponse = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/products' && result.request().method() === 'GET')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await (await listResponse).finished()
    await expect(form.getByLabel('상품 설명', { exact: true })).toHaveValue('연결이 바뀌어도 남을 초안')
    expect(featureReads).toBe(1)
    expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  } finally {
    release()
  }
})

test('기존 단일 태그의 내부 개행은 설명만 수정해도 그대로 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.features[901] = { ...unknownFeatures(901), tasteTags: ['owned\nfixture'], aromaTags: [], sourceName: '직접 작성한 검증 표본' }
  await page.goto('/admin')
  await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
  const form = page.getByRole('form', { name: '시험 탁주 상품 특성' })
  await form.getByLabel('상품 설명', { exact: true }).fill('태그를 바꾸지 않고 설명만 수정')
  await form.getByRole('button', { name: '특성 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('시험 탁주 특성이 저장되었습니다.')
  expect(api.features[901].tasteTags).toEqual(['owned\nfixture'])
  expect(api.features[901].aromaTags).toEqual([])
})

for (const switchProduct of [false, true]) {
  test(`특성 저장 대기 중 ${switchProduct ? '다른 상품' : '현재 상품의 새'} 초안은 이전 성공과 분리`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const submissions = []
    await page.route('**/api/admin/products/901/features', async (route) => {
      submissions.push(route.request().postDataJSON())
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/admin')
      const firstTrigger = page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true })
      await firstTrigger.click()
      const first = page.getByRole('form', { name: '시험 탁주 상품 특성' })
      await first.getByLabel('상품 설명', { exact: true }).fill('먼저 저장할 설명')
      await first.getByLabel('출처명', { exact: true }).fill('자체 검증 근거')
      await first.getByRole('button', { name: '특성 저장', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(1)
      await expect(firstTrigger).toBeDisabled()
      if (switchProduct)
        await page.locator('.table-row').filter({ hasText: '시험 사케' }).getByRole('button', { name: '특성 편집', exact: true }).click()
      const current = page.getByRole('form', { name: `${switchProduct ? '시험 사케' : '시험 탁주'} 상품 특성` })
      await current.getByLabel('상품 설명', { exact: true }).fill('아직 저장하지 않은 초안')
      release()
      await expect(page.getByRole('status')).toContainText('시험 탁주 특성이 저장되었습니다.')
      await expect(current.getByLabel('상품 설명', { exact: true })).toHaveValue('아직 저장하지 않은 초안')
      await expect(firstTrigger).toBeEnabled()
      expect(submissions).toHaveLength(1)
      expect(api.features[901].description).toBe('먼저 저장할 설명')
      expect(api.features[902]).toBeUndefined()
    } finally {
      release()
    }
  })
}

test('관리자 회원 변경·자기 삭제 차단·후기 삭제', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.reviews = [{ id: 11, productId: 901, userId: 'member', rating: 4, comment: '관리 검증 후기' }]
  await page.goto('/admin?tab=users')
  const current = page.locator('.table-row').filter({ hasText: '관리회원' })
  await expect(current.getByRole('button', { name: '삭제', exact: true })).toBeDisabled()
  await page.locator('.table-row').filter({ hasText: '시험회원' }).getByRole('button', { name: '편집', exact: true }).click()
  await page.getByLabel('이름', { exact: true }).fill('변경회원')
  await page.getByLabel('스탬프', { exact: true }).fill('9')
  await page.getByRole('button', { name: '변경 저장', exact: true }).click()
  const member = page.locator('.table-row').filter({ hasText: '변경회원' })
  await expect(member).toContainText('9개')
  await member.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(member).toHaveCount(0)
  await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '댓글', exact: true }).click()
  const review = page.locator('.table-row').filter({ hasText: '관리 검증 후기' })
  await expect(review.getByRole('link', { name: '상품 #901' })).toHaveAttribute('href', '/products/901')
  await review.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(review).toHaveCount(0)
})

test('마이페이지에서 명시취향을 저장·재편집하고 건너뛰기와 초기화를 구분', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/profile')
  await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
  await expect(page).toHaveURL('/preferences')
  const form = page.getByRole('form', { name: '내 취향 설정' })
  await expect(page.getByText('아직 입력하지 않음', { exact: true })).toBeVisible()
  await expect(form.getByLabel('최대 가격 (원)', { exact: true })).toHaveValue('')
  await form.getByLabel('주종 선호 상태').selectOption('tags')
  await form.getByRole('checkbox', { name: '탁주', exact: true }).check()
  await form.getByRole('checkbox', { name: '약 · 청주', exact: true }).check()
  const taste = form.getByRole('group', { name: '선호하는 맛', exact: true })
  const aroma = form.getByRole('group', { name: '선호하는 향', exact: true })
  await expect(taste.getByRole('button', { name: '아직 모르겠어요', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(taste.getByRole('textbox')).toHaveCount(0)
  await expect(aroma.getByRole('textbox')).toHaveCount(0)
  const dry = taste.getByRole('button', { name: '드라이한 맛', exact: true })
  await dry.focus()
  await dry.press('Space')
  await expect(dry).toHaveAttribute('aria-pressed', 'true')
  await taste.getByRole('button', { name: '단맛', exact: true }).click()
  const floral = aroma.getByRole('button', { name: '꽃향', exact: true })
  await floral.click()
  await form.getByLabel('선호 도수 (%)', { exact: true }).fill('80.25')
  await form.getByLabel('최소 가격 (원)', { exact: true }).fill('0')
  await form.getByLabel('최대 가격 (원)', { exact: true }).fill('0')
  await form.getByLabel('최소 도수 (%)', { exact: true }).fill('0')
  await form.getByLabel('최대 도수 (%)', { exact: true }).fill('10.5')
  await form.getByRole('button', { name: '취향 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('취향이 저장되었습니다.')
  expect(api.preferences.member).toEqual({ surveyStatus: 'COMPLETED', softPreferences: { categories: ['약 · 청주', '탁주'], tasteTags: ['dry', 'sweet'], aromaTags: ['floral'], targetAbvPercent: 80.25 }, hardConstraints: { minPriceKrw: 0, maxPriceKrw: 0, minAbvPercent: 0, maxAbvPercent: 10.5 } })
  const saved = api.calls.find((call) => call.method === 'PUT' && call.path === '/users/me/preferences')
  expect(Object.keys(saved.body)).toEqual(['surveyStatus', 'softPreferences', 'hardConstraints'])
  await page.reload()
  await expect(form.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('80.25')
  await expect(dry).toHaveAttribute('aria-pressed', 'true')
  await expect(floral).toHaveAttribute('aria-pressed', 'true')
  await expect(form.getByLabel('최대 가격 (원)', { exact: true })).toHaveValue('0')
  await form.getByLabel('최소 가격 (원)', { exact: true }).fill('100')
  await form.getByRole('button', { name: '취향 저장', exact: true }).click()
  const rangeError = form.getByRole('alert')
  await expect(rangeError).toHaveText('최대 가격은 최소 가격 이상이어야 합니다.')
  await form.getByRole('button', { name: '이번에는 건너뛰기', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click()
  await expect(form.getByLabel('최소 가격 (원)', { exact: true })).toHaveValue('100')
  await expect(rangeError).toBeVisible()
  await form.getByRole('button', { name: '이번에는 건너뛰기', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '건너뛰기', exact: true }).click()
  await expect(page.getByText('건너뜀', { exact: true })).toBeVisible()
  await expect(rangeError).toHaveCount(0)
  expect(api.preferences.member).toEqual(emptyPreference('SKIPPED'))
  await expect(form.getByLabel('최대 가격 (원)', { exact: true })).toHaveValue('')
  await form.getByRole('button', { name: '저장값 초기화', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '초기화', exact: true }).click()
  await expect(page.getByText('아직 입력하지 않음', { exact: true })).toBeVisible()
  expect(api.preferences.member).toEqual(emptyPreference())
  await form.getByLabel('주종 선호 상태').selectOption('empty')
  await aroma.getByRole('button', { name: '특별히 선호하는 향 없음', exact: true }).click()
  await form.getByRole('button', { name: '취향 저장', exact: true }).click()
  await expect(page.getByText('입력 완료', { exact: true })).toBeVisible()
  expect(api.preferences.member.softPreferences.categories).toEqual([])
  expect(api.preferences.member.softPreferences.tasteTags).toBeNull()
  expect(api.preferences.member.softPreferences.aromaTags).toEqual([])
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const width of [390, 1440]) {
  test(`취향 설정 ${width}px 역전 범위는 최대 입력에 연결하고 정정 뒤 한 번 저장`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    const original = emptyPreference('COMPLETED')
    original.softPreferences.categories = ['탁주']
    api.preferences.member = original
    const preferenceWrites = () => api.calls.filter(({ method, path }) => method === 'PUT' && path === '/users/me/preferences')
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/preferences')
    const form = page.getByRole('form', { name: '내 취향 설정' })
    const submit = form.getByRole('button', { name: '취향 저장', exact: true })
    const minPrice = form.getByLabel('최소 가격 (원)', { exact: true })
    const maxPrice = form.getByLabel('최대 가격 (원)', { exact: true })
    const minAbv = form.getByLabel('최소 도수 (%)', { exact: true })
    const maxAbv = form.getByLabel('최대 도수 (%)', { exact: true })
    const targetAbv = form.getByLabel('선호 도수 (%)', { exact: true })
    const dry = form.getByRole('group', { name: '선호하는 맛', exact: true }).getByRole('button', { name: '드라이한 맛', exact: true })
    const error = form.getByRole('alert')

    await targetAbv.fill('80.25')
    await dry.press('Space')
    await minPrice.fill('12000')
    await maxPrice.fill('6000')
    await expect(error).toHaveCount(0)
    await submit.press('Enter')
    await expect(error).toHaveText('최대 가격은 최소 가격 이상이어야 합니다.')
    await expect(maxPrice).toBeFocused()
    await expect(maxPrice).toBeInViewport({ ratio: 1 })
    await expect(maxPrice).toHaveAttribute('aria-invalid', 'true')
    await expect(maxPrice).toHaveAccessibleDescription('최대 가격은 최소 가격 이상이어야 합니다.')
    await expect(minPrice).toHaveValue('12000')
    await expect(maxPrice).toHaveValue('6000')
    expect(preferenceWrites()).toHaveLength(0)
    expect(api.preferences.member).toEqual(original)

    await minPrice.fill('0')
    await expect(error).toHaveCount(0)
    await expect(maxPrice).not.toHaveAttribute('aria-invalid', 'true')
    await maxPrice.fill('')
    await minAbv.fill('15')
    await maxAbv.fill('8.25')
    await submit.press('Enter')
    await expect(error).toHaveText('최대 도수는 최소 도수 이상이어야 합니다.')
    await expect(maxAbv).toBeFocused()
    await expect(maxAbv).toBeInViewport({ ratio: 1 })
    await expect(maxAbv).toHaveAttribute('aria-invalid', 'true')
    await expect(maxAbv).toHaveAccessibleDescription('최대 도수는 최소 도수 이상이어야 합니다.')
    await expect(minAbv).toHaveValue('15')
    await expect(maxAbv).toHaveValue('8.25')
    expect(preferenceWrites()).toHaveLength(0)
    expect(api.preferences.member).toEqual(original)

    await maxAbv.fill('17.25')
    await expect(error).toHaveCount(0)
    await expect(maxAbv).not.toHaveAttribute('aria-invalid', 'true')
    await expect(targetAbv).toHaveValue('80.25')
    await expect(dry).toHaveAttribute('aria-pressed', 'true')
    await submit.press('Enter')
    await expect(page.getByRole('status')).toContainText('취향이 저장되었습니다.')
    expect(preferenceWrites()).toHaveLength(1)
    expect(api.preferences.member).toEqual({
      surveyStatus: 'COMPLETED',
      softPreferences: { categories: ['탁주'], tasteTags: ['dry'], aromaTags: null, targetAbvPercent: 80.25 },
      hardConstraints: { minPriceKrw: 0, maxPriceKrw: null, minAbvPercent: 15, maxAbvPercent: 17.25 },
    })
  })
}

test('취향 읽기 실패에는 저장을 열지 않고 쓰기 오류 뒤에도 입력을 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let reads = 0
  let writes = 0
  await page.route('**/api/users/me/preferences', async (route) => {
    if (route.request().method() === 'GET' && ++reads === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    if (route.request().method() === 'PUT' && ++writes === 1) return route.fulfill({ status: 400, json: { data: null, message: null, error: { code: 'VALIDATION_FAILED', message: 'invalid', fields: { targetAbvPercent: '선호 도수를 다시 확인해 주세요.' } } } })
    await route.fallback()
  })
  await page.goto('/preferences')
  await expect(page.getByRole('heading', { name: '취향을 불러오지 못했습니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: '취향 저장', exact: true })).toHaveCount(0)
  expect(writes).toBe(0)
  await page.getByRole('button', { name: '취향 다시 불러오기', exact: true }).click()
  const form = page.getByRole('form', { name: '내 취향 설정' })
  await form.getByLabel('선호 도수 (%)', { exact: true }).fill('35.25')
  await form.getByRole('button', { name: '취향 저장', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('선호 도수를 다시 확인해 주세요.')
  await expect(form.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('35.25')
  expect(api.preferences.member).toBeUndefined()
  await form.getByRole('button', { name: '취향 저장', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('취향이 저장되었습니다.')
  expect(writes).toBe(2)
})

test('취향 저장 대기 중 새 입력과 재연결은 현재 초안을 바꾸지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submissions = []
  await page.route('**/api/users/me/preferences', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    submissions.push(route.request().postDataJSON())
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/preferences')
    const form = page.getByRole('form', { name: '내 취향 설정' })
    await form.getByLabel('선호 도수 (%)', { exact: true }).fill('10')
    await form.getByRole('button', { name: '취향 저장', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await expect(form.getByRole('button', { name: '취향 저장', exact: true })).toBeDisabled()
    await form.getByLabel('선호 도수 (%)', { exact: true }).fill('20')
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(form.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('20')
    release()
    await expect(page.getByRole('status')).toContainText('취향이 저장되었습니다.')
    await expect(form.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('20')
    expect(api.preferences.member.softPreferences.targetAbvPercent).toBe(10)
    expect(submissions).toHaveLength(1)
    expect(api.calls.filter((call) => call.method === 'GET' && call.path === '/users/me/preferences')).toHaveLength(1)
  } finally { release() }
})

for (const { method, status } of [{ method: 'GET', status: 200 }, { method: 'PUT', status: 200 }, { method: 'PUT', status: 401 }]) {
  test(`이전 계정의 늦은 취향 ${method} ${status} 결과가 새 계정에 섞이지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    const old = emptyPreference('COMPLETED')
    old.softPreferences.tasteTags = ['old-account-private-fixture']
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let held = false
    await page.route('**/api/users/me/preferences', async (route) => {
      if (route.request().method() !== method || held) return route.fallback()
      held = true
      await gate
      if (method === 'PUT' && status === 200) api.preferences.member = old
      await route.fulfill({ status, json: status === 200 ? success(old) : failure('UNAUTHORIZED') })
    })
    try {
      await page.goto('/preferences')
      if (method === 'PUT') {
        await page.getByLabel('선호 도수 (%)', { exact: true }).fill('10')
        await page.getByRole('button', { name: '취향 저장', exact: true }).click()
      }
      await expect.poll(() => held).toBe(true)
      await page.getByRole('link', { name: '마이페이지', exact: true }).click()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await page.getByLabel('아이디', { exact: true }).fill('other')
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-password')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
      await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
      const form = page.getByRole('form', { name: '내 취향 설정' })
      await form.getByLabel('선호 도수 (%)', { exact: true }).fill('25')
      const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/preferences' && result.request().method() === method)
      release()
      await (await response).finished()
      await expect(form.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('25')
      await expect(page.getByText('old-account-private-fixture')).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: '취향이 저장되었습니다.' })).toHaveCount(0)
      await expect(page.getByRole('alert')).toHaveCount(0)
      expect(api.preferences.other).toBeUndefined()
      await expect(page.getByText('아직 입력하지 않음', { exact: true })).toBeVisible()
    } finally { release() }
  })
}

test('취향 저장 중 같은 경로에 재진입하면 완료 뒤 최신값을 읽고 편집', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let writes = 0
  await page.route('**/api/users/me/preferences', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes += 1
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/preferences')
    await page.getByLabel('선호 도수 (%)', { exact: true }).fill('12.5')
    await page.getByRole('button', { name: '취향 저장', exact: true }).click()
    await expect.poll(() => writes).toBe(1)
    await page.getByRole('link', { name: '마이페이지', exact: true }).click()
    await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
    await expect(page.getByRole('form', { name: '내 취향 설정' })).toHaveCount(0)
    expect(api.calls.filter((call) => call.method === 'GET' && call.path === '/users/me/preferences')).toHaveLength(1)
    release()
    await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('12.5')
    expect(writes).toBe(1)
    expect(api.calls.filter((call) => call.method === 'GET' && call.path === '/users/me/preferences')).toHaveLength(2)
  } finally { release() }
})

test('취향 저장 중 같은 계정으로 다시 로그인해도 완료 뒤 최신값으로 편집', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let writes = 0
  await page.route('**/api/users/me/preferences', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes += 1
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/preferences')
    await page.getByLabel('선호 도수 (%)', { exact: true }).fill('12.5')
    await page.getByRole('button', { name: '취향 저장', exact: true }).click()
    await expect.poll(() => writes).toBe(1)
    await page.getByRole('link', { name: '마이페이지', exact: true }).click()
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await page.getByRole('link', { name: '로그인', exact: true }).click()
    await page.getByLabel('아이디', { exact: true }).fill('member')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-password')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('form[aria-label="내 취향 설정"]') || document.querySelector('[role="status"][aria-label="진행 중인 취향 저장을 기다리는 중입니다."]'))
    const premature = await page.getByRole('form', { name: '내 취향 설정' }).isVisible()
    if (premature) await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('')
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/preferences' && result.request().method() === 'PUT')
    release()
    await (await response).finished()
    await expect.poll(() => api.preferences.member?.softPreferences.targetAbvPercent).toBe(12.5)
    await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('12.5')
    expect(premature).toBe(false)
    expect(writes).toBe(1)
    expect(api.calls.filter((call) => call.method === 'GET' && call.path === '/users/me/preferences')).toHaveLength(2)
    await expect(page.getByRole('status').filter({ hasText: '취향이 저장되었습니다.' })).toHaveCount(0)
  } finally { release() }
})

test('비회원은 취향 API를 읽지 않고 원래 취향 경로로 로그인 복귀', async ({ page, api }) => {
  await page.goto('/preferences')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/preferences')
  expect(api.calls.some((call) => call.path === '/users/me/preferences')).toBe(false)
})

test('취향 API의 만료 응답은 기본값으로 저장하지 않고 다시 로그인으로 연결', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.route('**/api/users/me/preferences', (route) => route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }))
  await page.goto('/preferences')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/preferences')
  await expect(page.getByRole('button', { name: '취향 저장', exact: true })).toHaveCount(0)
  expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
})

test('외부 연결 상태와 무관하게 로컬 취향 API의 실제 전송 결과로 복구', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let writes = 0
  await page.route('**/api/users/me/preferences', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes += 1
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  await page.goto('/preferences')
  await page.getByLabel('선호 도수 (%)', { exact: true }).fill('12.5')
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('button', { name: '취향 저장', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '취향 저장', exact: true })).toBeEnabled()
  await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('12.5')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(writes).toBe(1)
  expect(api.preferences.member).toBeUndefined()
})

test('주문 내역은 확정·추정·미확인 금액과 삭제 상품을 구분', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.orders = [
    { oId: 101, userId: 'member', orderType: 'TAKEOUT', completed: 'Y', orderTime: '2026-10-31T10:00:00', totalPrice: 6000, priceBasis: 'ORDER_SNAPSHOT', details: [{ id: 1, productId: 901, name: '주문 상품', quantity: 1, unitPrice: 6000, sumPrice: 6000 }] },
    { oId: 102, userId: 'member', orderType: 'ONLINE', completed: 'N', orderTime: '2026-10-31T10:00:00', totalPrice: 7000, priceBasis: 'LEGACY_ESTIMATE', details: [{ id: 2, productId: null, name: '과거 상품', quantity: 1, unitPrice: 7000, sumPrice: 7000 }] },
    { oId: 103, userId: 'member', orderType: 'OFFLINE', completed: 'N', orderTime: '2026-10-31T10:00:00', totalPrice: null, priceBasis: null, details: [{ id: 3, productId: null, name: '미확인 상품', quantity: 1, unitPrice: null, sumPrice: null }] },
  ]
  await page.goto('/profile')
  await expect(page.getByText('주문 당시 금액', { exact: true })).toBeVisible()
  await expect(page.getByText('과거 주문 추정 금액', { exact: true })).toBeVisible()
  const unknown = page.locator('.profile-order-row').filter({ hasText: 'Order #103' })
  await expect(unknown.locator('.order-total')).toHaveText('금액 미확인')
  await expect(unknown).not.toContainText('0원')
  await expect(unknown).toContainText('금액 출처 미확인')
  await expect(unknown).toContainText('삭제된 상품')
  await expect(unknown.locator('a[href^="/products/"]')).toHaveCount(0)
  await expect(unknown.getByRole('link', { name: '주문 103 상세 보기', exact: true })).toHaveAttribute('href', '/orders/103')
})

test('관리자 주문 완료·삭제와 탈퇴 회원의 보존 이력 표시', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.orders = [{ oId: 501, userId: null, orderType: 'TAKEOUT', completed: 'N', orderTime: '2026-10-31T10:00:00', totalPrice: 6000, priceBasis: 'ORDER_SNAPSHOT', details: [{ id: 10, productId: null, name: '보존 상품', quantity: 1, unitPrice: 6000, sumPrice: 6000 }] }]
  await page.goto('/admin?tab=orders')
  await expect(page.getByText('탈퇴한 회원', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /#501/ }).click()
  await expect(page.getByText(/보존 상품/)).toContainText('삭제된 상품')
  await page.getByRole('button', { name: '완료', exact: true }).click()
  await expect(page.getByRole('button', { name: '완료', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(page.getByRole('button', { name: /#501/ })).toHaveCount(0)
})

const completionOrder = (oId, userId) => ({ oId, userId, orderType: 'TAKEOUT', completed: 'N', details: [], totalPrice: null })
const adminOrdersUrl = '/admin?tab=orders&page=1'

for (const width of [1280, 390]) {
  test(`현재 주문 완료 401은 이전 목록을 숨기고 원래 주문 탭으로 로그인 복귀 ${width}px`, async ({ page, api }, info) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.orders = [completionOrder(581, 'cached-customer')]
    await guardAdminReads(page, api)
    await page.setViewportSize({ width, height: 900 })
    let rejected = 0
    await page.route('**/api/admin/orders/581/complete', async (route) => {
      if (api.user) return route.fallback()
      rejected += 1
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    })
    await page.goto(adminOrdersUrl)
    const prior = page.getByText('cached-customer', { exact: true })
    const complete = page.getByRole('button', { name: '완료', exact: true })
    await expect(prior).toBeVisible()
    api.user = null
    const loginDestination = (url) => url.pathname === '/account' && url.searchParams.get('redirect') === adminOrdersUrl
    const outcome = Promise.race([
      page.waitForURL(loginDestination),
      page.getByText('로그인이 필요합니다.', { exact: true }).waitFor(),
    ])
    await complete.press('Enter'); await outcome
    const priorVisible = await prior.isVisible()
    if (priorVisible) {
      await expect(complete).toBeEnabled(); await complete.press('Enter')
      await expect.poll(() => rejected).toBe(2)
    }
    await info.attach('admin-completion-session.json', { body: JSON.stringify({ width, priorVisible, rejected }), contentType: 'application/json' })
    expect({ priorVisible, rejected }).toEqual({ priorVisible: false, rejected: 1 })
    await expect(page).toHaveURL(loginDestination)
    await expect(page.locator('.admin-table')).toHaveCount(0)
    await expect(page.getByText('관리자 로그인 상태가 만료되었습니다. 다시 로그인해 주세요.', { exact: true })).toBeVisible()
    api.orders = [completionOrder(581, 'current-customer')]
    await loginAdminRecovery(page)
    await expect(page).toHaveURL(adminOrdersUrl)
    await expect(page.getByText('current-customer', { exact: true })).toBeVisible()
    await expect(prior).toHaveCount(0)
    await expect(complete).toBeEnabled(); await complete.press('Enter')
    await expect(complete).toBeDisabled()
    await expect(page.getByText('주문을 완료 처리했습니다.', { exact: true })).toBeVisible()
    await expect(complete).toBeFocused()
    expect(api.calls.filter(({ method, path }) => method === 'PATCH' && path === '/admin/orders/581/complete')).toHaveLength(1)
    expect(api.orders[0].completed).toBe('Y')
  })
}

test('관리자 주문 완료 403·503은 목록과 미완료 상태를 보존하고 명시적 재시도만 허용', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.orders = [completionOrder(582, 'current-customer')]
  const remaining = [403, 503]
  await page.route('**/api/admin/orders/582/complete', async (route) => {
    const status = remaining.shift()
    if (status === undefined) return route.fallback()
    await route.fulfill({ status, json: failure(status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE') })
  })
  await page.goto(adminOrdersUrl)
  const complete = page.getByRole('button', { name: '완료', exact: true })
  for (const message of ['이 작업을 수행할 권한이 없습니다.', '서버에 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.']) {
    await complete.press('Enter')
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(page).toHaveURL(adminOrdersUrl)
    await expect(page.getByText('current-customer', { exact: true })).toBeVisible()
    await expect(complete).toBeEnabled()
    await expect(complete).toBeFocused()
    expect(api.orders[0].completed).toBe('N')
  }
  await complete.press('Enter')
  await expect(page.getByText('주문을 완료 처리했습니다.', { exact: true })).toBeVisible()
  expect(api.calls.filter(({ method, path }) => method === 'PATCH' && path === '/admin/orders/582/complete')).toHaveLength(1)
})

test('관리자 주문 완료는 처리 중과 처리 후 초점을 유지하고 한 번만 전송한다', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.orders = [completionOrder(585, 'current-customer')]
  await page.setViewportSize({ width: 1440, height: 900 })
  let release, attempts = 0
  const held = new Promise((resolve) => { release = resolve })
  await page.route('**/api/admin/orders/585/complete', async (route) => {
    attempts++
    await held
    return route.fallback()
  })
  try {
    await page.goto(adminOrdersUrl)
    const row = page.locator('.table-row').filter({ has: page.getByRole('button', { name: /^#585\s/ }) })
    const complete = row.getByRole('button', { name: '완료', exact: true })
    await complete.press('Enter')
    await expect.poll(() => attempts).toBe(1)
    await expect(complete).toBeDisabled()
    await expect(complete).toBeFocused()
    await page.keyboard.press('Enter')
    release()

    await expect(row.locator('[data-label="상태"]')).toHaveText('완료')
    await expect(page.getByText('주문을 완료 처리했습니다.', { exact: true })).toBeVisible()
    await expect(complete).toBeDisabled()
    await expect(complete).toHaveAttribute('tabindex', '-1')
    await expect(complete).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(row.getByRole('button', { name: '삭제', exact: true })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(row.getByRole('link', { name: '주문 585 상세 보기', exact: true })).toBeFocused()
    await expect(page).toHaveURL(adminOrdersUrl)
    expect(attempts).toBe(1)
    expect(api.calls.filter(({ method, path }) => method === 'PATCH' && path === '/admin/orders/585/complete')).toHaveLength(1)
  } finally { release() }
})

for (const nextId of ['admin', 'admin-next']) {
  test(`이전 관리자 완료의 늦은 401은 ${nextId}의 새 세션과 주문 목록을 바꾸지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.users.push({ id: 'admin-next', name: '새관리자', role: 'ADMIN', stamps: 0 })
    api.orders = [completionOrder(583, 'prior-customer')]
    let release, started = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/admin/orders/583/complete', async (route) => {
      started = true
      await gate
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    })
    try {
      await page.goto(adminOrdersUrl)
      await page.getByRole('button', { name: '완료', exact: true }).press('Enter')
      await expect.poll(() => started).toBe(true)
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await expect(page).toHaveURL('/')
      api.orders.push(completionOrder(584, 'new-customer'))
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await loginAdminRecovery(page, nextId)
      await expect(page).toHaveURL('/profile')
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '관리', exact: true }).click()
      await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '주문', exact: true }).click()
      const current = page.getByText('new-customer', { exact: true })
      await expect(current).toBeVisible()
      const originalOrderAction = page.locator('.table-row').filter({ hasText: 'prior-customer' }).getByRole('button', { name: '완료', exact: true })
      await expect(originalOrderAction).toBeDisabled()
      const newDetails = page.getByRole('link', { name: '주문 584 상세 보기', exact: true })
      await newDetails.focus()
      const delayed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/admin/orders/583/complete')
      release(); await (await delayed).finished()
      await expect(originalOrderAction).toBeEnabled()
      await expect(newDetails).toBeFocused()
      await expect(current).toBeVisible()
      await expect(page).toHaveURL(adminOrdersUrl)
      await expect(page.getByText('로그인이 필요합니다.', { exact: true })).toHaveCount(0)
      expect(api.user.id).toBe(nextId)
    } finally { release() }
  })
}

for (const viewport of [{ name: '일반', width: 1280, height: 900 }, { name: '좁은 웹', width: 390, height: 844 }]) {
  test(`${viewport.name} 화면의 삭제 처리 중에도 키보드 포커스는 확인창 안에 유지`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let attempts = 0
    await page.route('**/api/admin/products/901', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      attempts += 1
      await gate
      await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    })
    try {
      await page.goto('/admin')
      const trigger = page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '삭제', exact: true })
      await trigger.click()
      const dialog = page.getByRole('alertdialog')
      await expect(dialog).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(dialog.getByRole('button', { name: '삭제', exact: true })).toBeFocused()
      await page.keyboard.press('Enter')
      await expect.poll(() => attempts).toBe(1)
      await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
      await page.keyboard.press('Tab')
      await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Shift+Tab')
      await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeVisible()
      const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/admin/products/901')
      release()
      await (await response).finished()
      await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeEnabled()
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(dialog.getByRole('button', { name: '삭제', exact: true })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      expect(attempts).toBe(1)
      expect(api.catalog.some((product) => product.id === 901)).toBe(true)
    } finally {
      release()
    }
  })
}

async function loginFavoriteAccount(page, id) {
  await page.getByRole('link', { name: '로그인', exact: true }).click()
  await page.getByLabel('아이디', { exact: true }).fill(id)
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-password')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
  await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
}

test('본인 찜 목록은 최근 담은 순서·현재 상품 정보와 링크를 표시하고 해제 뒤 빈 목록으로 복구', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [902, 901]
  api.catalog[1].price = 13000
  await page.goto('/profile')
  await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
  await expect(page.getByRole('heading', { name: '내 찜 목록', exact: true })).toBeVisible()
  await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케', '시험 탁주'])
  await expect(page.locator('.favorite-item').first()).toContainText('13,000원')
  await page.getByRole('link', { name: '시험 사케', exact: true }).click()
  await expect(page).toHaveURL('/products/902')
  await expect(page.getByRole('heading', { name: '시험 사케', level: 1, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '시험 사케 찜 해제', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await page.getByRole('button', { name: '시험 사케 찜 해제', exact: true }).click()
  await expect(page.locator('.favorite-item')).toHaveCount(1)
  await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).click()
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
  await expect(page.getByRole('link', { name: '주류 둘러보기', exact: true })).toHaveAttribute('href', '/products')
  expect(api.favorites.member).toEqual([])
  const listGets = api.calls.filter((call) => call.path === '/users/me/favorites' && call.method === 'GET')
  expect(listGets.length).toBeGreaterThan(0)
  expect(listGets.every((call) => call.query.size === '12')).toBe(true)
  expect(api.calls).toContainEqual(expect.objectContaining({ method: 'GET', path: '/users/me/favorites/902', query: {} }))
})

test('찜 페이지는 필요한 열두 상품만 읽고 마지막 항목 해제·상품 삭제 뒤 유효한 페이지로 이동', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.catalog = Array.from({ length: 14 }, (_, index) => ({ ...products[0], id: 1000 + index, name: `찜 시연 ${index}` }))
  api.favorites.member = api.catalog.map((item) => item.id).reverse()
  await page.goto('/favorites?page=2')
  await expect(page.locator('.favorite-item')).toHaveCount(2)
  await expect(page.locator('.favorite-item h2')).toHaveText(['찜 시연 1', '찜 시연 0'])
  expect(api.calls.filter((call) => call.path === '/users/me/favorites')).toEqual([expect.objectContaining({ query: { page: '2', size: '12' } })])
  api.catalog = api.catalog.filter((item) => item.id !== 1001)
  await page.getByRole('button', { name: '찜 시연 1 찜 해제', exact: true }).click()
  await expect(page.locator('.favorite-item')).toHaveCount(1)
  await page.getByRole('button', { name: '찜 시연 0 찜 해제', exact: true }).click()
  await expect(page).toHaveURL('/favorites?page=1')
  await expect(page.locator('.favorite-item')).toHaveCount(12)
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toHaveCount(0)
  expect(api.calls.filter((call) => call.path === '/users/me/favorites').every((call) => call.query.size === '12')).toBe(true)
})

test('비회원 찜 목록은 API를 읽지 않고 목적지를 보존하며 조회 실패는 빈 목록으로 표시하지 않음', async ({ page, api }) => {
  await page.goto('/favorites?page=2')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/favorites?page=2')
  expect(api.calls.some((call) => call.path === '/users/me/favorites')).toBe(false)
  api.user = api.users.find((user) => user.id === 'member')
  let failed = true
  await page.route('**/api/users/me/favorites?*', (route) => failed ? route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }) : route.fallback())
  await page.goto('/favorites')
  await expect(page.getByRole('heading', { name: '찜 목록을 불러오지 못했습니다' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toHaveCount(0)
  failed = false
  await page.getByRole('button', { name: '찜 다시 불러오기' }).click()
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
})

for (const status of [200, 401]) {
  test(`이전 계정의 늦은 찜 해제 ${status}가 새 계정의 목록·세션을 바꾸지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    api.favorites.member = [901]
    api.favorites.other = [902]
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let attempts = 0
    await page.route('**/api/users/me/favorites/901', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      attempts += 1
      await gate
      if (status === 200) api.favorites.member = []
      await route.fulfill({ status, json: status === 200 ? success({ productId: 901, favorited: false }) : failure('UNAUTHORIZED') })
    })
    try {
      await page.goto('/favorites')
      await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).click()
      await expect.poll(() => attempts).toBe(1)
      await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toBeDisabled()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await loginFavoriteAccount(page, 'other')
      await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
      const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/favorites/901' && result.request().method() === 'DELETE')
      release()
      await (await response).finished()
      // A subsequent visible user operation also crosses the old response callback boundary.
      await page.getByRole('button', { name: '찜 목록 새로고침' }).click()
      await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
      await expect(page.getByText('다른회원님', { exact: true })).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: '찜을 해제했습니다.' })).toHaveCount(0)
      expect(api.favorites.other).toEqual([902])
      expect(attempts).toBe(1)
    } finally { release() }
  })
}

test('진행 중 찜 해제는 중복 전송을 막고 같은 계정 재로그인 뒤 새 읽기까지 기다림', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let attempts = 0
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    attempts += 1
    await gate
    api.favorites.member = []
    await route.fulfill({ json: success({ productId: 901, favorited: false }) })
  })
  try {
    await page.goto('/favorites')
    const remove = page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })
    await remove.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => attempts).toBe(1)
    await expect(remove).toBeDisabled()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await loginFavoriteAccount(page, 'member')
    await expect(page.getByRole('status', { name: '진행 중인 찜 저장을 기다리는 중입니다.' })).toBeVisible()
    await expect(page.locator('.favorite-item')).toHaveCount(0)
    expect(api.calls.filter((call) => call.path === '/users/me/favorites')).toHaveLength(1)
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/favorites/901' && result.request().method() === 'DELETE')
    release()
    await (await response).finished()
    await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/users/me/favorites')).toHaveLength(2)
    expect(attempts).toBe(1)
    await expect(page.getByRole('status').filter({ hasText: '찜을 해제했습니다.' })).toHaveCount(0)
  } finally { release() }
})

test('찜 해제 뒤 늦은 이전 목록 GET이 삭제 상품을 되살리지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901, 902]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let armed = false
  let held = false
  await page.route('**/api/users/me/favorites?*', async (route) => {
    if (!armed || held) return route.fallback()
    held = true
    const snapshot = products.map((item) => ({ ...item }))
    await gate
    await route.fulfill({ json: success(pageOf(snapshot)) })
  })
  try {
    await page.goto('/favorites')
    await expect(page.locator('.favorite-item')).toHaveCount(2)
    armed = true
    await page.getByRole('button', { name: '찜 목록 새로고침' }).click()
    await expect.poll(() => held).toBe(true)
    await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).click()
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/favorites' && result.request().method() === 'GET')
    release()
    await (await response).finished()
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
    await expect(page.getByText('총 1개', { exact: true })).toBeVisible()
  } finally { release() }
})

test('찜 해제 실패는 항목을 보존하고 재연결 재전송 없이 명시적 재시도만 허용', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901]
  let attempts = 0
  let failed = true
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    attempts += 1
    if (failed) await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    else await route.fallback()
  })
  await page.goto('/favorites')
  // 초기 읽기가 끝난 항목의 쓰기 실패를 검증하므로 로드 전에 offline을 주입하지 않는다.
  const remove = page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })
  await expect(remove).toBeVisible()
  await expect(remove).toBeEnabled()
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await remove.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '찜 목록 새로고침' }).click()
  await expect(page.locator('.favorite-item')).toHaveCount(1)
  expect(attempts).toBe(1)
  failed = false
  await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).click()
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
  expect(attempts).toBe(2)
})

test('본인 찜 조회 401은 목록을 숨기고 현재 목적지로 다시 로그인하게 함', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.route('**/api/users/me/favorites?*', (route) => route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }))
  await page.goto('/favorites?page=2')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/favorites?page=2')
  await expect(page.locator('.favorite-item')).toHaveCount(0)
})

test('상세의 단건 찜 토글은 목록 전체 조회 없이 저장·해제하고 새로고침과 좁은 화면에서도 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/products')
  await expect(page.locator('.product-card')).toHaveCount(2)
  expect(api.calls.some((call) => call.path.startsWith('/users/me/favorites'))).toBe(false)
  await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
  const add = page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })
  await expect(add).toHaveAttribute('aria-pressed', 'false')
  await add.focus()
  await page.keyboard.press('Enter')
  const remove = page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })
  await expect(remove).toHaveAttribute('aria-pressed', 'true')
  expect(api.favorites.member).toEqual([901])
  expect(api.calls.some((call) => call.path === '/users/me/favorites')).toBe(false)
  await page.reload()
  await expect(remove).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await remove.click()
  await expect(add).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
  expect(api.calls.filter((call) => ['PUT', 'DELETE'].includes(call.method) && call.path === '/users/me/favorites/901').map((call) => [call.method, call.body])).toEqual([['PUT', null], ['DELETE', null]])
})

test('상세 찜 상태는 첫 페이지 밖에 있는 상품도 단건 GET으로 확인하고 조회 실패를 미등록으로 추정하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.catalog.push(...Array.from({ length: 13 }, (_, index) => ({ ...products[1], id: 1000 + index, name: `추가 시연 ${index}` })))
  api.favorites.member = [...api.catalog.filter((item) => item.id !== 901).map((item) => item.id), 901]
  let failed = true
  await page.route('**/api/users/me/favorites/901', (route) => route.request().method() === 'GET' && failed ? route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }) : route.fallback())
  await page.goto('/products/901')
  await expect(page.getByText('찜 상태를 확인하지 못했습니다.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toHaveCount(0)
  failed = false
  await page.getByRole('button', { name: '찜 상태 다시 확인', exact: true }).click()
  await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(api.calls.some((call) => call.path === '/users/me/favorites')).toBe(false)
  expect(api.calls.some((call) => call.method === 'PUT')).toBe(false)
})

test('찜 저장 중 반대 의도·중복 전송을 차단하고 동일 계정 재로그인 후 서버 확정을 다시 읽음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let attempts = 0
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    await gate
    api.favorites.member = [901]
    await route.fulfill({ json: success({ productId: 901, favorited: true }) })
  })
  try {
    await page.goto('/products/901')
    const add = page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })
    await add.click()
    await expect.poll(() => attempts).toBe(1)
    await expect(add).toBeDisabled()
    await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toHaveCount(0)
    await add.evaluate((button) => button.click())
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await loginFavoriteAccount(page, 'member')
    await expect(page.getByRole('status', { name: '진행 중인 찜 저장을 기다리는 중입니다.' })).toBeVisible()
    await expect(page.locator('.favorite-item')).toHaveCount(0)
    expect(api.calls.some((call) => call.path === '/users/me/favorites')).toBe(false)
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/favorites/901' && result.request().method() === 'PUT')
    release()
    await (await response).finished()
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 탁주'])
    expect(attempts).toBe(1)
    await expect(page.getByRole('status').filter({ hasText: '찜에 저장했습니다.' })).toHaveCount(0)
    await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).click()
    await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
    expect(api.favorites.member).toEqual([])
  } finally { release() }
})

test('비회원 상세는 찜 API를 호출하지 않고 상세 목적지를 가진 로그인 진입만 제공', async ({ page, api }) => {
  await page.goto('/products/901')
  await expect(page.getByRole('link', { name: '로그인하고 찜하기', exact: true })).toHaveAttribute('href', '/account?redirect=%2Fproducts%2F901')
  expect(api.calls.some((call) => call.path.startsWith('/users/me/favorites'))).toBe(false)
  await page.getByRole('link', { name: '로그인하고 찜하기', exact: true }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/products/901')
})

test('390px 상세 찜 세션 만료 후 같은 상세 주소로 돌아오고 쓰기를 자동 재전송하지 않는다', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  const target = '/products/901?from=search&tag=dry%2Csweet#main-content'
  let writes = 0
  await page.route('**/api/users/me/favorites/901', (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes += 1
    api.user = null
    return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(target)
  const favorite = page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })
  await expect(favorite).toHaveAttribute('aria-pressed', 'false')
  await favorite.press('Enter')
  const login = page.getByRole('link', { name: '로그인하고 찜하기', exact: true })
  await expect(login).toBeVisible()
  await expect(favorite).toHaveCount(0)
  await login.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === target)

  await page.getByLabel('아이디', { exact: true }).fill('member')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('form.auth-form').getByRole('button', { name: '로그인', exact: true }).press('Enter')
  await expect(page).toHaveURL(target)
  await expect(favorite).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('main')).toBeFocused()
  expect(writes).toBe(1)
  expect(api.favorites.member ?? []).toEqual([])
})

for (const status of [200, 401]) {
  test(`이전 계정의 늦은 찜 상태 GET ${status}가 새 계정 상세에 섞이지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let held = false
    await page.route('**/api/users/me/favorites/901', async (route) => {
      if (route.request().method() !== 'GET' || held) return route.fallback()
      held = true
      await gate
      await route.fulfill({ status, json: status === 200 ? success({ productId: 901, favorited: true }) : failure('UNAUTHORIZED') })
    })
    try {
      await page.goto('/products/901')
      await expect.poll(() => held).toBe(true)
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await loginFavoriteAccount(page, 'other')
      await page.getByRole('link', { name: '주류 둘러보기', exact: true }).click()
      await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
      await expect(page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })).toHaveAttribute('aria-pressed', 'false')
      const response = page.waitForResponse((result) => new URL(result.url()).pathname === '/api/users/me/favorites/901' && result.request().method() === 'GET')
      release()
      await (await response).finished()
      await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
      await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
      await expect(page.getByText('다른회원님', { exact: true })).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
    } finally { release() }
  })
}

test('찜 저장 응답이 실패해도 실제 서버 상태를 다시 읽고 중복 PUT을 자동 재전송하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let writes = 0
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    writes += 1
    api.favorites.member = [901]
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  await page.goto('/products/901')
  await page.getByRole('button', { name: '시험 탁주 찜하기', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
  await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
  await expect(page.locator('.favorite-item h2')).toHaveText(['시험 탁주'])
  expect(writes).toBe(1)
})

test('삭제된 상품의 찜 PUT 거절은 저장 성공으로 표시하지 않고 관리자도 자기 계정만 사용', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.favorites.member = [901]
  await page.route('**/api/users/me/favorites/901', (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 404, json: failure('NOT_FOUND') }) : route.fallback())
  await page.goto('/products/901')
  await expect(page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: '시험 탁주 찜하기', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: '시험 탁주 찜하기', exact: true })).toBeEnabled()
  await expect(page.getByRole('status').filter({ hasText: '찜에 저장했습니다.' })).toHaveCount(0)
  expect(api.favorites.admin).toBeUndefined()
  expect(api.favorites.member).toEqual([901])
})

for (const width of [1280, 390]) {
  test(`찜 해제 이후 ${width}px 목록에서 다음 상품 해제로 키보드 포커스를 이어감`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    api.favorites.member = [901, 902]
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/favorites')
    await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
    await expect(page.getByRole('button', { name: '시험 사케 찜 해제', exact: true })).toBeFocused()
  })
}

test('찜 해제 이후 마지막 상품이 없어지면 둘러보기로 키보드 포커스를 이어감', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901]
  await page.goto('/favorites')
  await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '아직 찜한 상품이 없습니다' })).toBeVisible()
  await expect(page.getByRole('link', { name: '주류 둘러보기', exact: true })).toBeFocused()
})

test('찜 해제 이후 마지막 페이지 보정에서도 남은 상품으로 키보드 포커스를 이어감', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.catalog = Array.from({ length: 13 }, (_, index) => ({ ...products[0], id: 1000 + index, name: `포커스 시연 ${index}` }))
  api.favorites.member = api.catalog.map((item) => item.id).reverse()
  await page.goto('/favorites?page=2')
  await page.getByRole('button', { name: '포커스 시연 0 찜 해제', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/favorites?page=1')
  await expect(page.locator('.favorite-item')).toHaveCount(12)
  await expect(page.getByRole('button', { name: '포커스 시연 12 찜 해제', exact: true })).toBeFocused()
})

test('찜 해제 이후 권위 조회가 실패하면 재조회 버튼으로 키보드 포커스를 이어감', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901]
  let reads = 0
  await page.route('**/api/users/me/favorites?*', (route) => ++reads === 1 ? route.fallback() : route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }))
  await page.goto('/favorites')
  await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '찜 목록을 불러오지 못했습니다' })).toBeVisible()
  await expect(page.getByRole('button', { name: '찜 다시 불러오기', exact: true })).toBeFocused()
})

test('찜 해제 이후 쓰기가 거절되면 보존된 같은 상품으로 키보드 포커스를 이어감', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901]
  await page.route('**/api/users/me/favorites/901', (route) => route.request().method() === 'DELETE' ? route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }) : route.fallback())
  await page.goto('/favorites')
  await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toBeVisible()
  const retry = page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })
  await expect(retry).toBeEnabled()
  await expect(retry).toBeFocused()
})

test('찜 목록 마지막 행 해제 후에는 이전 행으로 포커스를 이어감', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901, 902]
  await page.goto('/favorites')
  await page.getByRole('button', { name: '시험 사케 찜 해제', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.favorite-item h2')).toHaveText(['시험 탁주'])
  await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toBeFocused()
})

test('찜 응답을 기다리다 Tab으로 이동한 사용자의 포커스를 돌려 빼앗지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901, 902]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    await gate
    api.favorites.member = [902]
    await route.fulfill({ json: success({ productId: 901, favorited: false }) })
  })
  try {
    await page.goto('/favorites')
    await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: '내 찜 목록', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    const profile = page.getByRole('link', { name: '마이페이지', exact: true })
    await expect(profile).toBeFocused()
    release()
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
    await expect(profile).toBeFocused()
    await expect(page.getByRole('button', { name: '시험 사케 찜 해제', exact: true })).not.toBeFocused()
  } finally { release() }
})

test('찜 해제 중 화면을 떠나 새로 진입하면 이전 화면의 포커스 의도를 가져오지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.favorites.member = [901, 902]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/me/favorites/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    await gate
    api.favorites.member = [902]
    await route.fulfill({ json: success({ productId: 901, favorited: false }) })
  })
  try {
    await page.goto('/favorites')
    await page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: '내 찜 목록', exact: true })).toBeFocused()
    await page.getByRole('link', { name: '마이페이지', exact: true }).click()
    await page.getByRole('link', { name: '내 찜 목록', exact: true }).click()
    await expect(page.getByRole('button', { name: '시험 탁주 찜 해제', exact: true })).toBeDisabled()
    release()
    await expect(page.locator('.favorite-item h2')).toHaveText(['시험 사케'])
    await expect(page.getByRole('button', { name: '시험 사케 찜 해제', exact: true })).not.toBeFocused()
  } finally { release() }
})

test('목록 아래에서 찜 해제를 시작해도 임시 포커스가 화면을 위로 끌어올리지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.catalog = Array.from({ length: 12 }, (_, index) => ({ ...products[0], id: 1000 + index, name: `스크롤 시연 ${index}` }))
  api.favorites.member = api.catalog.map((item) => item.id)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/me/favorites/1011', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    await gate
    api.favorites.member = api.favorites.member.filter((id) => id !== 1011)
    await route.fulfill({ json: success({ productId: 1011, favorited: false }) })
  })
  try {
    await page.setViewportSize({ width: 1280, height: 600 })
    await page.goto('/favorites')
    const remove = page.getByRole('button', { name: '스크롤 시연 11 찜 해제', exact: true })
    await remove.scrollIntoViewIfNeeded()
    await remove.focus()
    const before = await page.evaluate(() => scrollY)
    expect(before).toBeGreaterThan(0)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: '내 찜 목록', exact: true })).toBeFocused()
    expect(await page.evaluate(() => scrollY)).toBe(before)
    release()
    await expect(page.getByRole('button', { name: '스크롤 시연 10 찜 해제', exact: true })).toBeFocused()
  } finally { release() }
})

test('이전 둘러보기 주소는 공개 상품 목록과 현재 상세로 이어진다', async ({ page, api }) => {
  await page.goto('/discover')
  await expect(page).toHaveURL('/products')
  await expect(page.getByRole('heading', { name: '전체 주류 둘러보기', level: 1, exact: true })).toBeVisible()
  await expect(page.locator('.product-card h2')).toHaveText(['시험 탁주', '시험 사케'])
  expect(api.calls.filter((call) => call.path === '/products')).toEqual([expect.objectContaining({ method: 'GET', query: { sort: 'name', page: '1', size: '12' }, body: null })])
  expect(api.calls.some((call) => call.path === '/users/me/preferences')).toBe(false)
  await page.getByRole('link', { name: '시험 탁주', exact: true }).press('Enter')
  await expect(page).toHaveURL('/products/901')
  await expect(page.getByRole('heading', { name: '시험 탁주', level: 1 })).toBeVisible()
})

test('설문 건너뛰기 저장 후 상품 목록에 도달하고 SKIPPED 값을 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/preferences')
  await page.getByLabel('선호 도수 (%)', { exact: true }).fill('12.5')
  await page.getByRole('button', { name: '이번에는 건너뛰기', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '건너뛰기', exact: true }).click()
  await expect(page.getByText('건너뜀', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: '전체 주류 둘러보기', exact: true }).click()
  await expect(page).toHaveURL('/products')
  await expect(page.locator('.product-card')).toHaveCount(2)
  expect(api.preferences.member).toEqual(emptyPreference('SKIPPED'))
  expect(api.calls.filter((call) => call.method === 'PUT' && call.path === '/users/me/preferences')).toHaveLength(1)
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '마이', exact: true }).click()
  await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
  await expect(page.getByText('건너뜀', { exact: true })).toBeVisible()
  await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('')
})

test('아직 입력하지 않은 신규 계정은 취향 쓰기 없이 상품 목록을 둘러볼 수 있음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/preferences')
  await expect(page.getByText('아직 입력하지 않음', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: '전체 주류 둘러보기', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(2)
  expect(api.preferences.member).toBeUndefined()
  expect(api.calls.some((call) => call.path === '/users/me/preferences' && call.method === 'PUT')).toBe(false)
})

test('저장 완료한 취향과 필수 조건은 프로필에서 상품 목록을 보고 돌아와도 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  const stored = emptyPreference('COMPLETED')
  stored.softPreferences.tasteTags = ['owned\nfixture']
  stored.softPreferences.targetAbvPercent = 80.25
  stored.hardConstraints.maxPriceKrw = 0
  stored.hardConstraints.maxAbvPercent = 10
  api.preferences.member = stored
  await page.goto('/profile')
  await page.getByRole('link', { name: '전체 주류 둘러보기', exact: true }).click()
  await expect(page.locator('.product-card')).toHaveCount(2)
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '마이', exact: true }).click()
  await page.getByRole('link', { name: '내 취향 설정', exact: true }).click()
  await expect(page.getByText('입력 완료', { exact: true })).toBeVisible()
  const taste = page.getByRole('group', { name: '선호하는 맛', exact: true })
  const legacy = taste.getByRole('button', { name: /이전에 저장한 맛 owned\s+fixture 삭제/ })
  await expect(legacy).toBeVisible()
  await expect(taste.getByRole('textbox')).toHaveCount(0)
  await expect(page.getByLabel('선호 도수 (%)', { exact: true })).toHaveValue('80.25')
  await expect(page.getByLabel('최대 가격 (원)', { exact: true })).toHaveValue('0')
  expect(api.preferences.member).toEqual(stored)
  expect(api.calls.some((call) => call.path === '/users/me/preferences' && call.method === 'PUT')).toBe(false)
  const save = page.getByRole('button', { name: '취향 저장', exact: true })
  await taste.getByRole('button', { name: '단맛', exact: true }).click()
  await save.click()
  await expect.poll(() => api.preferences.member.softPreferences.tasteTags).toEqual(['owned\nfixture', 'sweet'])
  await expect(legacy).toBeVisible()
  await legacy.focus()
  await legacy.press('Enter')
  await expect(legacy).toHaveCount(0)
  await expect(taste.getByRole('button', { name: '아직 모르겠어요', exact: true })).toBeFocused()
  await save.click()
  await expect.poll(() => api.preferences.member.softPreferences.tasteTags).toEqual(['sweet'])
})

for (const nextEdit of ['same', 'other', 'new', 'reopen']) {
  test(`관리자 상품 저장 완료는 ${nextEdit} 편집의 새 초안을 지우지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog[0].img = 'takju1.webp'
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const submissions = []
    await page.route('**/api/admin/products/901', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      submissions.push(route.request().postDataJSON())
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/admin')
      await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '편집', exact: true }).click()
      await page.getByLabel('가격', { exact: true }).fill('7000')
      await page.getByRole('button', { name: '변경 저장', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(1)
      if (nextEdit === 'other') await page.locator('.table-row').filter({ hasText: '시험 사케' }).getByRole('button', { name: '편집', exact: true }).click()
      if (nextEdit === 'new' || nextEdit === 'reopen') await page.getByRole('button', { name: '편집 취소', exact: true }).click()
      if (nextEdit === 'reopen') await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '편집', exact: true }).click()
      const nextName = nextEdit === 'reopen' ? '시험 탁주' : '보존할 새 상품 초안'
      const nextPrice = nextEdit === 'reopen' ? '7000' : '8000'
      await page.getByLabel('상품명', { exact: true }).fill(nextName)
      await page.getByLabel('가격', { exact: true }).fill(nextPrice)
      release()
      await expect(page.getByRole('status').filter({ hasText: '상품 정보가 저장되었습니다.' })).toBeVisible()
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page.getByLabel('상품명', { exact: true })).toHaveValue(nextName)
      await expect(page.getByLabel('가격', { exact: true })).toHaveValue(nextPrice)
      await expect(page.getByRole('button', { name: nextEdit === 'new' ? '상품 등록' : '변경 저장', exact: true })).toBeEnabled()
      expect(submissions).toHaveLength(1)
      expect(submissions[0].price).toBe(7000)
      expect(api.catalog.find((item) => item.id === 901).price).toBe(7000)
      expect(api.catalog.find((item) => item.id === 902).price).toBe(12000)
    } finally { release() }
  })
}

test('관리자 매장 저장 완료는 다른 매장의 새 초안을 지우지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.markets = [{ id: 201, name: '시연 첫 매장', latitude: 37, longitude: 127 }, { id: 202, name: '시연 둘째 매장', latitude: 38, longitude: 128 }]
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let attempts = 0
  await page.route('**/api/admin/markets/201', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/admin?tab=markets')
    await page.locator('.table-row').filter({ hasText: '시연 첫 매장' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('위도', { exact: true }).fill('37.5')
    await page.getByRole('button', { name: '변경 저장', exact: true }).click()
    await expect.poll(() => attempts).toBe(1)
    await page.locator('.table-row').filter({ hasText: '시연 둘째 매장' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('매장명', { exact: true }).fill('보존할 매장 초안')
    release()
    await expect(page.getByRole('status').filter({ hasText: '매장 정보가 저장되었습니다.' })).toBeVisible()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByLabel('매장명', { exact: true })).toHaveValue('보존할 매장 초안')
    expect(api.markets.find((item) => item.id === 201).latitude).toBe(37.5)
    expect(api.markets.find((item) => item.id === 202).name).toBe('시연 둘째 매장')
  } finally { release() }
})

test('관리자 회원 저장 완료는 다른 회원의 새 초안을 닫지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let attempts = 0
  await page.route('**/api/admin/users/member', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/admin?tab=users')
    await page.locator('.table-row').filter({ hasText: '시험회원' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('이름', { exact: true }).fill('저장할 회원 이름')
    await page.getByRole('button', { name: '변경 저장', exact: true }).click()
    await expect.poll(() => attempts).toBe(1)
    await page.locator('.table-row').filter({ hasText: '다른회원' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('이름', { exact: true }).fill('보존할 회원 초안')
    release()
    await expect(page.getByRole('status').filter({ hasText: '회원 정보가 저장되었습니다.' })).toBeVisible()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('보존할 회원 초안')
    await expect(page.getByText('other 회원', { exact: true })).toBeVisible()
    expect(api.users.find((item) => item.id === 'member').name).toBe('저장할 회원 이름')
    expect(api.users.find((item) => item.id === 'other').name).toBe('다른회원')
  } finally { release() }
})

test('관리자 신규 상품 등록 완료도 제출 뒤 작성한 다음 초안을 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submissions = []
  await page.route('**/api/admin/products', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    submissions.push(route.request().postDataJSON())
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/admin')
    await page.getByLabel('상품명', { exact: true }).fill('제출한 신규 상품')
    await page.locator('.admin-form').getByLabel('주종', { exact: true }).selectOption('탁주')
    await page.getByLabel('가격', { exact: true }).fill('7000')
    await page.getByLabel('이미지 파일명', { exact: true }).fill('takju1.webp')
    const abv = page.getByLabel('도수', { exact: true })
    await abv.fill('6.25')
    await page.getByRole('button', { name: '상품 등록', exact: true }).click()
    await expect.poll(() => submissions.length).toBe(1)
    await page.getByLabel('상품명', { exact: true }).fill('아직 제출하지 않은 다음 상품')
    await abv.fill('15.5')
    release()
    await expect(page.getByRole('status').filter({ hasText: '상품 정보가 저장되었습니다.' })).toBeVisible()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('아직 제출하지 않은 다음 상품')
    await expect(abv).toHaveValue('15.5')
    expect(api.catalog.find((item) => item.name === '제출한 신규 상품').abv).toBe(6.25)
    expect(api.catalog.some((item) => item.name === '아직 제출하지 않은 다음 상품')).toBe(false)
    expect(submissions).toHaveLength(1)
  } finally { release() }
})

test('관리자 저장 거절 뒤 새 대상 초안을 유지하고 명시적 다음 저장은 그 대상만 변경', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog.forEach((item) => { item.img = 'takju1.webp' })
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let attempts = 0
  await page.route('**/api/admin/products/901', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    await gate
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await page.goto('/admin')
    await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('가격', { exact: true }).fill('7000')
    await page.getByRole('button', { name: '변경 저장', exact: true }).click()
    await expect.poll(() => attempts).toBe(1)
    await page.locator('.table-row').filter({ hasText: '시험 사케' }).getByRole('button', { name: '편집', exact: true }).click()
    await page.getByLabel('상품명', { exact: true }).fill('다음 대상 상품')
    await page.getByLabel('가격', { exact: true }).fill('15000')
    release()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByRole('button', { name: '변경 저장', exact: true })).toBeEnabled()
    await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('다음 대상 상품')
    await page.getByRole('button', { name: '변경 저장', exact: true }).click()
    await expect(page.locator('.table-row').filter({ hasText: '다음 대상 상품' })).toContainText('15,000원')
    expect(api.catalog.find((item) => item.id === 901).price).toBe(6000)
    expect(api.catalog.find((item) => item.id === 902).name).toBe('다음 대상 상품')
    expect(attempts).toBe(1)
  } finally { release() }
})

test('관리자 제출 후 새 편집을 하지 않으면 성공 뒤 기존처럼 폼을 초기화', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog[0].img = 'takju1.webp'
  await page.goto('/admin')
  await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '편집', exact: true }).click()
  await page.getByLabel('가격', { exact: true }).fill('7000')
  await page.getByRole('button', { name: '변경 저장', exact: true }).click()
  await expect(page.locator('.table-row').filter({ hasText: '시험 탁주' })).toContainText('7,000원')
  await expect(page.getByRole('button', { name: '상품 등록', exact: true })).toBeEnabled()
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('가격', { exact: true })).toHaveValue('0')
  await expect(page.getByLabel('도수', { exact: true })).toHaveValue('')
})

for (const tab of ['products', 'markets', 'users', 'comments', 'orders']) {
  test(`관리자 ${tab} 마지막 페이지 삭제 뒤 남은 목록 페이지로 복귀`, async ({ page, api }) => {
    const admin = api.users.find((user) => user.id === 'admin')
    api.user = admin
    let target
    if (tab === 'products') {
      api.catalog = Array.from({ length: 21 }, (_, index) => ({ ...products[0], id: 3000 + index, name: `페이지 상품 ${index}` }))
      target = '페이지 상품 20'
    } else if (tab === 'markets') {
      api.markets = Array.from({ length: 21 }, (_, index) => ({ id: 4000 + index, name: `페이지 매장 ${index}`, latitude: 37, longitude: 127 }))
      target = '페이지 매장 20'
    } else if (tab === 'users') {
      api.users = [admin, ...Array.from({ length: 20 }, (_, index) => ({ id: `page-member-${index + 1}`, name: `페이지 회원 ${index + 1}`, role: 'USER', stamps: 0 }))]
      target = '페이지 회원 20'
    } else if (tab === 'comments') {
      api.reviews = Array.from({ length: 21 }, (_, index) => ({ id: 5000 + index, userId: 'member', productId: 901, rating: 5, comment: `페이지 후기 ${index}` }))
      target = '페이지 후기 20'
    } else {
      api.orders = Array.from({ length: 21 }, (_, index) => ({ oId: 6000 + index, userId: 'member', orderType: 'TAKEOUT', completed: 'N', orderTime: '2026-11-01T07:00:00', totalPrice: 6000, priceBasis: 'ORDER_SNAPSHOT', details: [] }))
      target = '#6020'
    }
    await page.goto(`/admin?tab=${tab}&page=2`)
    await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
    await page.locator('.table-row').filter({ hasText: target }).getByRole('button', { name: '삭제', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    const stored = tab === 'products' ? api.catalog : tab === 'markets' ? api.markets : tab === 'users' ? api.users : tab === 'comments' ? api.reviews : api.orders
    expect(stored).toHaveLength(20)
    await expect(page).toHaveURL((url) => url.pathname === '/admin' && url.searchParams.get('tab') === tab && url.searchParams.get('page') === '1')
    await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(20)
    await expect(page.locator('.state-panel')).toHaveCount(0)
  })
}

const adminPageProducts = (count) => Array.from({ length: count }, (_, index) => ({ ...products[0], id: 7000 + index, name: `경계 상품 ${index}` }))

test('관리자 범위 밖 직접 링크는 성공 조회 후 마지막 페이지로 replace 보정하고 정상 빈 목록은 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog = adminPageProducts(21)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let requested = false
  await page.route('**/api/products?**', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('page') !== '99') return route.fallback()
    requested = true
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/profile')
    await page.getByRole('link', { name: '관리', exact: true }).click()
    await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(20)
    await page.evaluate(() => { window.history.pushState({}, '', '/admin?tab=products&page=99'); window.dispatchEvent(new PopStateEvent('popstate')) })
    await expect.poll(() => requested).toBe(true)
    await expect(page).toHaveURL(/page=99$/)
    await expect(page.getByText('등록된 상품 정보가 없습니다', { exact: true })).toHaveCount(0)
    release()
    await expect(page).toHaveURL(/page=2$/)
    await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
    await page.goBack()
    await expect(page).toHaveURL(/\/admin$/)
    api.catalog = []
    await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
    await expect(page.getByText('등록된 상품 정보가 없습니다', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/admin$/)
  } finally { release() }
})

test('관리자 외부 삭제 후 권위 재조회로 페이지를 보정하면서 작성 중 초안을 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog = adminPageProducts(41)
  await page.goto('/admin?tab=products&page=3')
  await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
  await page.getByLabel('상품명', { exact: true }).fill('아직 저장하지 않은 상품')
  api.catalog = api.catalog.slice(0, 20)
  await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
  await expect(page).toHaveURL(/page=1$/)
  await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(20)
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('아직 저장하지 않은 상품')
  expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(0)
})

test('관리자 마지막 행 삭제 거절은 페이지와 항목을 유지하고 명시적 재시도만 삭제', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog = adminPageProducts(21)
  let attempts = 0
  await page.route('**/api/admin/products/7020', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.goto('/admin?tab=products&page=2')
  await page.locator('.table-row').filter({ hasText: '경계 상품 20' }).getByRole('button', { name: '삭제', exact: true }).press('Enter')
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true })
  const heading = page.getByRole('heading', { name: '상품 관리', exact: true })
  await confirm.press('Enter')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(confirm).toBeEnabled()
  await expect(heading).not.toBeFocused()
  await expect(page).toHaveURL(/page=2$/)
  await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
  expect(api.catalog).toHaveLength(21)
  expect(attempts).toBe(1)
  await confirm.press('Enter')
  await expect(page).toHaveURL(/page=1$/)
  await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(20)
  await expect(heading).toBeFocused()
  const refresh = page.getByRole('button', { name: '현재 탭 새로고침', exact: true })
  await expect(refresh).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(refresh).toBeFocused()
  expect(attempts).toBe(2)
})

test('관리자 상품 삭제 취소는 원래 버튼으로 돌아가고 포인터 삭제는 제목 초점을 강제하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin?tab=products&page=1')
  const row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
  const trigger = row.getByRole('button', { name: '삭제', exact: true })
  const dialog = page.getByRole('alertdialog')
  const deletes = () => api.calls.filter((call) => call.method === 'DELETE')
  await trigger.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  expect(deletes()).toHaveLength(0)
  await trigger.click()
  await dialog.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(row).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(page.getByRole('heading', { name: '상품 관리', exact: true })).not.toBeFocused()
  expect(deletes().map((call) => call.path)).toEqual(['/admin/products/901'])
})

test('관리자 범위 밖 읽기 실패를 빈 목록이나 페이지 보정으로 숨기지 않고 재시도', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog = adminPageProducts(21)
  api.catalogFailures = 1
  await page.goto('/admin?tab=products&page=9')
  await expect(page.getByText('상품 정보를 불러오지 못했습니다', { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/page=9$/)
  await expect(page.getByText('등록된 상품 정보가 없습니다', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '다시 시도', exact: true }).click()
  await expect(page).toHaveURL(/page=2$/)
  await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
})

for (const leave of ['page', 'tab']) {
  test(`관리자 늦은 이전 페이지 결과는 사용자의 ${leave} 이동을 되돌리지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog = adminPageProducts(41)
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let held = false
    let delivered = false
    let reads = 0
    await page.route('**/api/products?**', async (route) => {
      const url = new URL(route.request().url())
      if (url.searchParams.get('page') !== '3') return route.fallback()
      reads += 1
      if (reads !== 2) return route.fallback()
      held = true
      await gate
      await route.fulfill({ json: success(pageOf(api.catalog.slice(0, 20), 20, 3)) })
      delivered = true
    })
    try {
      await page.goto('/admin?tab=products&page=3')
      await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
      await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
      await expect.poll(() => held).toBe(true)
      if (leave === 'page') await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '이전', exact: true }).click()
      else await page.getByRole('navigation', { name: '관리 메뉴', exact: true }).getByRole('button', { name: '매장', exact: true }).click()
      const current = leave === 'page' ? /tab=products&page=2$/ : /tab=markets&page=1$/
      await expect(page).toHaveURL(current)
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page).toHaveURL(current)
      if (leave === 'page') {
        await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(20)
        await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true }).click()
        await expect.poll(() => reads).toBe(3)
        await expect(page.locator('.table-row:not(.table-head)')).toHaveCount(1)
        await expect(page).toHaveURL(/tab=products&page=3$/)
      } else await expect(page.getByText('등록된 매장 정보가 없습니다', { exact: true })).toBeVisible()
    } finally { release() }
  })
}

for (const change of ['new-product', 'new-note']) {
  test(`데모 주문 완료는 전송 뒤 ${change} 다음 주문 입력을 지우지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const submissions = []
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      submissions.push(route.request().postDataJSON())
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/products/901')
      await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
      await page.getByLabel('테이블·요청 사항', { exact: true }).fill('제출한 요청')
      await page.getByRole('button', { name: '6,000원 주문하기', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(1)
      if (change === 'new-product') {
        await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
        await page.locator('.product-card').filter({ hasText: '시험 사케' }).getByRole('button', { name: '빠른 담기', exact: true }).click()
      } else await page.getByLabel('테이블·요청 사항', { exact: true }).fill('다음 주문 요청')
      release()
      await expect(page.getByText('주문이 접수되었습니다.', { exact: true })).toBeVisible()
      await expect.poll(() => api.orders.length).toBe(1)
      expect(api.orders[0].details.map((item) => ({ productId: item.productId, quantity: item.quantity }))).toEqual([{ productId: 901, quantity: 1 }])
      expect(api.orders[0].orderTable).toBe('제출한 요청')
      if (change === 'new-product') await expect(page).toHaveURL('/products')
      if (change === 'new-note') {
        await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
        await page.locator('.product-card').filter({ hasText: '시험 사케' }).getByRole('button', { name: '빠른 담기', exact: true }).click()
      }
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ }).click()
      await expect(page.getByRole('spinbutton', { name: '시험 사케 수량', exact: true })).toHaveValue('1')
      await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveCount(0)
      await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue(change === 'new-note' ? '다음 주문 요청' : '')
      expect(submissions).toHaveLength(1)
    } finally { release() }
  })
}

for (const change of ['additional-quantity', 're-added-line', 'decreased-quantity', 'rejected-order']) {
  test(`접수 중 장바구니 ${change} 경계는 제출량과 다음 입력을 구분`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    if (change === 'rejected-order') api.orderFailures = 1
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const submissions = []
    await page.route('**/api/orders', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      submissions.push(route.request().postDataJSON())
      await gate
      await route.fallback()
    })
    const cartLink = () => page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: /장바구니/ })
    try {
      await page.goto('/products/901')
      await page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true }).fill('2')
      await page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true }).press('Enter')
      await page.getByRole('button', { name: '2개 장바구니에 담기', exact: true }).click()
      await cartLink().click()
      await page.getByLabel('테이블·요청 사항', { exact: true }).fill('처음 요청')
      await page.getByRole('button', { name: '12,000원 주문하기', exact: true }).click()
      await expect.poll(() => submissions.length).toBe(1)
      await expect(page.getByText(/이미 전송한 상품과 수량은 변경되지 않습니다/)).toBeVisible()
      await page.locator('.checkout-form').evaluate((form) => form.requestSubmit())
      expect(submissions).toHaveLength(1)
      if (change === 're-added-line') {
        await page.getByRole('button', { name: '시험 탁주 삭제', exact: true }).click()
        await page.getByRole('link', { name: '전체 주류 보기', exact: true }).click()
        await page.locator('.product-card').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '빠른 담기', exact: true }).click()
        await cartLink().click()
        await page.getByLabel('테이블·요청 사항', { exact: true }).fill('다시 연 화면의 요청')
      } else {
        await page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true }).fill(change === 'decreased-quantity' ? '1' : '3')
        await page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true }).press('Enter')
        await page.getByLabel('테이블·요청 사항', { exact: true }).fill('다음 요청')
        if (change === 'decreased-quantity') {
          await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
          await page.locator('.product-card').filter({ hasText: '시험 사케' }).getByRole('button', { name: '빠른 담기', exact: true }).click()
        }
      }
      release()
      if (change === 'rejected-order') {
        await expect(page.getByRole('alert')).toBeVisible()
        await expect(page.getByRole('button', { name: '18,000원 주문하기', exact: true })).toBeEnabled()
        await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('3')
        await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue('다음 요청')
        expect(api.orders).toHaveLength(0)
        expect(submissions).toHaveLength(1)
        await page.getByRole('button', { name: '18,000원 주문하기', exact: true }).click()
        await expect(page).toHaveURL('/profile')
        expect(api.orders[0].details[0].quantity).toBe(3)
        expect(api.orders[0].orderTable).toBe('다음 요청')
        expect(submissions).toHaveLength(2)
      } else {
        await expect(page.getByText('주문이 접수되었습니다.', { exact: true })).toBeVisible()
        if (change === 're-added-line') await expect(page).toHaveURL('/cart')
        else if (change === 'decreased-quantity') await expect(page).toHaveURL('/products')
        else { await expect(page).toHaveURL('/profile'); await cartLink().click() }
        if (change === 'decreased-quantity') await cartLink().click()
        const name = change === 'decreased-quantity' ? '시험 사케' : '시험 탁주'
        await expect(page.getByRole('spinbutton', { name: `${name} 수량`, exact: true })).toHaveValue('1')
        await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue(change === 're-added-line' ? '다시 연 화면의 요청' : '다음 요청')
        expect(api.orders).toHaveLength(1)
        expect(api.orders[0].details.map((item) => item.quantity)).toEqual([2])
        expect(api.orders[0].orderTable).toBe('처음 요청')
        expect(submissions).toHaveLength(1)
      }
    } finally { release() }
  })
}

for (const failureKind of ['server-error', 'network-error']) {
  test(`회원가입 완료 뒤 ${failureKind} 자동 로그인 실패는 재가입 없이 로그인으로 복구`, async ({ page, api }) => {
    let loginAttempts = 0
    await page.route('**/api/auth/login', async (route) => {
      loginAttempts += 1
      if (loginAttempts !== 1) return route.fallback()
      if (failureKind === 'network-error') return route.abort('failed')
      await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    })
    await page.goto('/account?redirect=/cart')
    await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
    await page.getByLabel('아이디', { exact: true }).fill('created-member')
    await page.getByRole('button', { name: '중복 확인', exact: true }).click()
    await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
    await page.getByLabel('이름', { exact: true }).fill('가입복구회원')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect.poll(() => loginAttempts).toBe(1)
    expect(api.users.filter((user) => user.id === 'created-member')).toHaveLength(1)
    expect(api.user).toBeNull()
    expect(api.calls.filter((call) => call.path === '/users/id-available')).toHaveLength(1)
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: /^(회원가입|로그인)$/ }).click()
    await expect(page).toHaveURL('/cart')
    expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/users')).toHaveLength(1)
    expect(loginAttempts).toBe(2)
    expect(api.user.id).toBe('created-member')
  })
}

async function prepareJoin(page, id = 'recovery-member') {
  await page.goto('/account?redirect=/cart')
  await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
  await page.getByLabel('아이디', { exact: true }).fill(id)
  await page.getByRole('button', { name: '중복 확인', exact: true }).click()
  await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
  await page.getByLabel('이름', { exact: true }).fill('복구흐름회원')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
}

for (const width of [390, 1280, 1440, 1920]) test(`계정 ${width}px 로그인·가입은 홍보 패널 없이 단일 중심 폼과 입력 동선을 유지`, async ({ page, api }) => {
  await page.setViewportSize({ width, height: 900 }); await page.goto('/account?redirect=%2Fcart')
  const layout = page.locator('.account-layout'), form = page.locator('.auth-form')
  for (const mode of ['login', 'join']) {
    if (mode === 'join') await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).press('Enter')
    await expect(form).toHaveCount(1); await expect(layout.getByRole('heading')).toHaveCount(1)
    await expect(layout.getByRole('complementary')).toHaveCount(0)
    const geometry = await layout.evaluate((element) => {
      const card = element.getBoundingClientRect(), form = element.querySelector('form').getBoundingClientRect()
      return { viewport: innerWidth, document: document.documentElement.scrollWidth, width: card.width,
        center: (card.left + card.right) / 2, formCenter: (form.left + form.right) / 2,
        controls: [...element.querySelectorAll('input,select,button')].map((control) => { const rect = control.getBoundingClientRect(); return { left: rect.left, right: rect.right, height: rect.height } }) }
    })
    expect(geometry.width).toBeLessThanOrEqual(650); expect(geometry.document).toBeLessThanOrEqual(width)
    expect(geometry.center).toBeCloseTo(geometry.viewport / 2, 1); expect(geometry.formCenter).toBeCloseTo(geometry.center, 1)
    for (const control of geometry.controls) {
      expect(control.height).toBeGreaterThanOrEqual(44); expect(control.left).toBeGreaterThanOrEqual(0); expect(control.right).toBeLessThanOrEqual(width)
    }
    const id = form.getByLabel('아이디', { exact: true }); await id.fill('layout-member'); await id.press('Tab')
    await expect(mode === 'login' ? form.getByLabel('비밀번호', { exact: true }) : form.getByRole('button', { name: '중복 확인', exact: true })).toBeFocused()
    await expect(page).toHaveURL('/account?redirect=%2Fcart')
  }
  expect(api.calls.filter((call) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method))).toEqual([])
})

for (const width of [390, 1280]) {
  test(`가입 ${width}px은 공백 이름을 전송하지 않고 수정 후 기존 입력과 취향으로 완료`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: 844 })
    await prepareJoin(page, 'name-validation-member')
    const name = page.getByLabel('이름', { exact: true })
    const password = page.getByLabel('비밀번호', { exact: true })
    const submit = page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true })
    const taste = page.getByRole('group', { name: '선호 주종', exact: true }).getByRole('button', { name: '탁주', exact: true })
    await taste.click()
    for (const blank of ['   ', '\u3000', '\u00a0']) {
      await name.fill(blank)
      await submit.press('Enter')
      await expect(name).toBeFocused()
      await expect(name).toHaveValue(blank)
      await expect(name).toHaveAttribute('aria-invalid', 'true')
      await expect(name).toHaveAccessibleDescription('이름은 공백을 제외한 글자를 포함해 100자 이내로 입력해 주세요.')
      await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('name-validation-member')
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
      await expect(password).toHaveValue('fixture-pass')
      await expect(taste).toHaveAttribute('aria-pressed', 'true')
      expect(api.calls.filter((call) => call.method === 'POST')).toEqual([])
    }
    await name.fill('  가입 회원  ')
    await expect(name).not.toHaveAttribute('aria-invalid', 'true')
    await expect(page.locator('.auth-form').getByRole('alert')).toHaveCount(0)
    await submit.press('Enter')
    await expect(page).toHaveURL('/preferences')
    const review = page.getByRole('form', { name: '가입 취향 확인', exact: true })
    await expect(review).toContainText('탁주')
    await review.getByRole('button', { name: '지금은 건너뛰기', exact: true }).press('Enter')
    await expect(page).toHaveURL('/cart')
    const writes = api.calls.filter((call) => call.method === 'POST')
    expect(writes.map((call) => call.path)).toEqual(['/users', '/auth/login'])
    expect(writes[0].body).toEqual({ id: 'name-validation-member', name: '가입 회원', pass: 'fixture-pass' })
  })
}

for (const width of [1280, 390]) {
  test(`가입 ${width}px은 72 UTF-8바이트 초과를 전송 전에 알려주고 입력을 고쳐 완료`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: 844 })
    await prepareJoin(page, 'byte-limit-member')
    const form = page.locator('.auth-form')
    const password = form.getByLabel('비밀번호', { exact: true })
    const submit = form.getByRole('button', { name: '회원가입', exact: true })
    const error = form.getByRole('alert')
    const taste = form.getByRole('group', { name: '선호 주종', exact: true }).getByRole('button', { name: '탁주', exact: true })
    await taste.click()
    for (const value of ['한'.repeat(25), '😀'.repeat(19), 'a'.repeat(73)]) {
      await password.fill(value)
      await expect(error).toHaveCount(0)
      await expect(password).not.toHaveAttribute('aria-invalid')
      await expect(password).toHaveAttribute('aria-describedby', 'join-password-limit')
      await submit.focus(); await submit.press('Enter')
      await expect(error).toContainText('UTF-8 최대72바이트')
      await expect(error).toHaveAttribute('id', 'join-password-error')
      await expect(password).toBeFocused()
      await expect(password).toBeInViewport({ ratio: 1 })
      await expect(password).toHaveAttribute('aria-invalid', 'true')
      await expect(password).toHaveAccessibleDescription(/비밀번호는 .*UTF-8 최대72바이트.*현재 \d+\/72바이트/)
      await expect(password).toHaveValue(value)
      await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('byte-limit-member')
      await expect(page.getByLabel('이름', { exact: true })).toHaveValue('복구흐름회원')
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
      await expect(taste).toHaveAttribute('aria-pressed', 'true')
      expect(api.calls.filter((call) => call.method === 'POST' && ['/users', '/auth/login'].includes(call.path))).toEqual([])
    }
    const modes = page.getByRole('group', { name: '계정 메뉴', exact: true })
    await modes.getByRole('button', { name: '로그인', exact: true }).press('Enter')
    await expect(error).toHaveCount(0)
    await expect(password).not.toHaveAttribute('aria-describedby')
    await modes.getByRole('button', { name: '회원가입', exact: true }).press('Enter')
    await expect(password).toHaveValue('a'.repeat(73))
    await expect(error).toHaveCount(0)
    await expect(taste).toHaveAttribute('aria-pressed', 'true')
    await submit.press('Enter')
    await expect(error).toBeVisible()
    // Leading/trailing spaces remain literal; this value is exactly 72 UTF-8 bytes.
    const accepted = ' ' + '한'.repeat(23) + 'a '
    expect(new TextEncoder().encode(accepted).byteLength).toBe(72)
    await password.fill(accepted)
    await expect(error).toHaveCount(0)
    await expect(password).not.toHaveAttribute('aria-invalid')
    await expect(password).toHaveAttribute('aria-describedby', 'join-password-limit')
    await submit.focus(); await submit.press('Enter')
    await expect(page).toHaveURL('/preferences')
    const review = page.getByRole('form', { name: '가입 취향 확인', exact: true })
    await expect(review).toContainText('탁주')
    await review.getByRole('button', { name: '지금은 건너뛰기', exact: true }).press('Enter')
    await expect(page).toHaveURL('/cart')
    const writes = api.calls.filter((call) => call.method === 'POST' && ['/users', '/auth/login'].includes(call.path))
    expect(writes.map((call) => call.path)).toEqual(['/users', '/auth/login'])
    expect(writes.every((call) => call.body.pass === accepted)).toBe(true)
    expect(api.user.id).toBe('byte-limit-member')
  })
}

test('가입의 새 비밀번호 제한은 기존 로그인 비밀번호를 변경하거나 차단하지 않음', async ({ page, api }) => {
  await page.goto('/account?redirect=/cart')
  const literal = ' ' + '한'.repeat(30) + ' '
  await page.getByLabel('아이디', { exact: true }).fill('member')
  await page.getByLabel('비밀번호', { exact: true }).fill(literal)
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  expect(api.calls.find((call) => call.method === 'POST' && call.path === '/auth/login').body.pass).toBe(literal)
})

for (const failureKind of ['server-error', 'network-error', 'field-error']) {
  test(`가입 요청 ${failureKind}는 중복 재확인 없이 입력과 명시적 재가입을 유지`, async ({ page, api }) => {
    let attempts = 0
    await page.route('**/api/users', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      attempts += 1
      if (attempts === 1) {
        if (failureKind === 'network-error') return route.abort('failed')
        return route.fulfill(failureKind === 'field-error'
          ? { status: 400, json: { data: null, error: { code: 'BAD_REQUEST', fields: { name: '이름을 확인해 주세요.' } } } }
          : { status: 503, json: failure('SERVICE_UNAVAILABLE') })
      }
      await route.fallback()
    })
    await prepareJoin(page)
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true })).toBeEnabled()
    await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('recovery-member')
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('복구흐름회원')
    await expect(page.getByLabel('비밀번호', { exact: true })).toHaveValue('fixture-pass')
    expect(api.users.some((user) => user.id === 'recovery-member')).toBe(false)
    expect(api.calls.filter((call) => call.path === '/auth/login')).toHaveLength(0)
    expect(api.calls.filter((call) => call.path === '/users/id-available')).toHaveLength(1)
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect(page).toHaveURL('/cart')
    expect(attempts).toBe(2)
  })
}

for (const [width, status, code] of [[390, 400, 'BAD_REQUEST'], [1280, 409, 'CONFLICT']]) {
  test(`가입 ${width}px ${status} 아이디 경쟁은 한 번 재확인하고 새 아이디로 복구`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: 844 })
    await prepareJoin(page)
    const submit = page.locator('.auth-form').locator('button[type=submit]')
    const taste = page.getByRole('group', { name: '선호 주종', exact: true }).getByRole('button', { name: '탁주', exact: true })
    await taste.click()
    api.users.push({ id: 'recovery-member', name: '다른 요청의 회원', role: 'USER', stamps: 0 })
    let registrations = 0, confirmations = 0, release
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/users', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      registrations += 1
      if (route.request().postDataJSON().id === 'recovery-member') return route.fulfill({ status, json: failure(code) })
      await route.fallback()
    })
    await page.route('**/api/users/id-available?**', async (route) => {
      if (new URL(route.request().url()).searchParams.get('id') === 'recovery-member') {
        confirmations += 1
        await gate
      }
      await route.fallback()
    })
    try {
      await submit.press('Enter')
      await expect.poll(() => confirmations).toBe(1)
      for (const label of ['아이디', '이름', '비밀번호']) await expect(page.getByLabel(label, { exact: true })).toBeDisabled()
      await expect(submit).toBeDisabled()
      release()
      await expect(page.getByText('이미 사용 중인 아이디입니다.', { exact: true })).toBeVisible()
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toHaveCount(0)
      await expect(submit).toBeDisabled()
      await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('recovery-member')
      await expect(page.getByLabel('이름', { exact: true })).toHaveValue('복구흐름회원')
      await expect(page.getByLabel('비밀번호', { exact: true })).toHaveValue('fixture-pass')
      await expect(taste).toHaveAttribute('aria-pressed', 'true')
      await expect(page).toHaveURL('/account?redirect=/cart')
      await page.getByLabel('비밀번호', { exact: true }).press('Enter')
      expect(registrations).toBe(1)
      expect(confirmations).toBe(1)
      expect(api.calls.filter((call) => call.path === '/auth/login')).toHaveLength(0)
      await page.getByLabel('아이디', { exact: true }).fill('another-recovery-member')
      await expect(submit).toBeDisabled()
      await page.getByRole('button', { name: '중복 확인', exact: true }).press('Enter')
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
      await submit.press('Enter')
      await expect(page).toHaveURL('/preferences')
      const review = page.getByRole('form', { name: '가입 취향 확인', exact: true })
      await expect(review).toContainText('탁주')
      await review.getByRole('button', { name: '지금은 건너뛰기', exact: true }).press('Enter')
      await expect(page).toHaveURL('/cart')
      expect(registrations).toBe(2)
      expect(api.calls.filter((call) => call.path === '/auth/login')).toHaveLength(1)
      expect(api.user.id).toBe('another-recovery-member')
    } finally { release() }
  })
}

for (const confirmation of ['available', 'failed', 'unknown']) {
  test(`가입 거절 후 아이디 재확인 ${confirmation}는 충돌을 단정하지 않고 명시적 복구`, async ({ page, api }) => {
    await prepareJoin(page)
    let attempts = 0, confirmations = 0
    await page.route('**/api/users', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      attempts += 1
      if (attempts === 1) return route.fulfill({ status: 400, json: failure('BAD_REQUEST') })
      await route.fallback()
    })
    await page.route('**/api/users/id-available?**', async (route) => {
      confirmations += 1
      if (confirmations > 1 || confirmation === 'available') return route.fallback()
      return route.fulfill(confirmation === 'failed'
        ? { status: 503, json: failure('SERVICE_UNAVAILABLE') }
        : { json: success({ available: 'unknown' }) })
    })
    const submit = page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true })
    await submit.press('Enter')
    await expect.poll(() => confirmations).toBe(1)
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('이미 사용 중인 아이디입니다.', { exact: true })).toHaveCount(0)
    if (confirmation === 'available') {
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
      await expect(submit).toBeEnabled()
    } else {
      await expect(page.getByText('아이디 중복 확인을 다시 해 주세요.', { exact: true })).toBeVisible()
      await expect(submit).toBeDisabled()
      await page.getByRole('button', { name: '중복 확인', exact: true }).press('Enter')
      await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
    }
    expect(attempts).toBe(1)
    expect(api.calls.filter((call) => call.path === '/auth/login')).toHaveLength(0)
    await submit.press('Enter')
    await expect(page).toHaveURL('/cart')
    expect(attempts).toBe(2)
    expect(api.user.id).toBe('recovery-member')
  })
}

test('명시적으로 아이디를 다시 확인하는 동안 기존 승인으로 가입할 수 없음', async ({ page, api }) => {
  await prepareJoin(page)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  api.users.push({ id: 'recovery-member', name: '다른 요청의 회원', role: 'USER', stamps: 0 })
  await page.route('**/api/users/id-available?**', async (route) => {
    await gate
    await route.fallback()
  })
  const submit = page.locator('.auth-form button[type=submit]')
  try {
    const check = page.getByRole('button', { name: '중복 확인', exact: true })
    await check.press('Enter')
    await expect(check).toBeDisabled()
    await expect(submit).toBeDisabled()
    await page.getByLabel('비밀번호', { exact: true }).press('Enter')
    expect(api.calls.filter((call) => call.path === '/users')).toHaveLength(0)
    release()
    await expect(page.getByText('이미 사용 중인 아이디입니다.', { exact: true })).toBeVisible()
    await expect(check).toBeEnabled()
    await expect(submit).toBeDisabled()
  } finally { release() }
})

test('가입 거절의 늦은 중복 재확인은 떠난 뒤 새 계정 폼에 적용되지 않음', async ({ page }) => {
  await prepareJoin(page)
  let release, pending = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users', (route) => route.fulfill({ status: 409, json: failure('CONFLICT') }))
  await page.route('**/api/users/id-available?**', async (route) => {
    pending = true
    await gate
    await route.fulfill({ json: success({ available: false }) })
  })
  try {
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).press('Enter')
    await expect.poll(() => pending).toBe(true)
    await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
    release()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL('/products')
    await page.getByRole('link', { name: '로그인', exact: true }).click()
    await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('')
    await expect(page.getByText('이미 사용 중인 아이디입니다.', { exact: true })).toHaveCount(0)
    await expect(page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true })).toBeDisabled()
  } finally { release() }
})

test('가입과 자동 로그인 대기는 자격 입력·모드를 고정하고 복구 로그인 거절 뒤 명시적 재입력을 허용', async ({ page, api }) => {
  let releaseJoin, releaseLogin
  const joinGate = new Promise((resolve) => { releaseJoin = resolve })
  const loginGate = new Promise((resolve) => { releaseLogin = resolve })
  const registrations = [], logins = []
  await page.route('**/api/users', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    registrations.push(route.request().postDataJSON())
    await joinGate
    await route.fallback()
  })
  await page.route('**/api/auth/login', async (route) => {
    logins.push(route.request().postDataJSON())
    if (logins.length === 1) { await loginGate; return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') }) }
    if (logins.length === 2) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    await route.fallback()
  })
  try {
    await prepareJoin(page)
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect.poll(() => registrations.length).toBe(1)
    for (const label of ['아이디', '이름', '비밀번호']) await expect(page.getByLabel(label, { exact: true })).toBeDisabled()
    for (const name of ['로그인', '회원가입']) await expect(page.locator('.segmented').getByRole('button', { name, exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '중복 확인', exact: true })).toBeDisabled()
    await page.locator('.auth-form').evaluate((form) => form.requestSubmit())
    expect(registrations).toHaveLength(1)
    releaseJoin()
    await expect.poll(() => logins.length).toBe(1)
    await expect(page.getByLabel('아이디', { exact: true })).toBeDisabled()
    releaseLogin()
    await expect(page.getByRole('alert')).toContainText('회원가입은 완료되었지만')
    await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('recovery-member')
    await expect(page.getByLabel('비밀번호', { exact: true })).toHaveValue('')
    await expect(page.getByLabel('이름', { exact: true })).toHaveCount(0)
    await page.getByLabel('비밀번호', { exact: true }).fill('wrong-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('로그인이 필요합니다.')
    await expect(page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true })).toBeEnabled()
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page).toHaveURL('/cart')
    expect(registrations).toHaveLength(1)
    expect(logins).toHaveLength(3)
    expect(logins[0]).toEqual({ id: 'recovery-member', pass: 'fixture-pass' })
    expect(api.users.filter((user) => user.id === 'recovery-member')).toHaveLength(1)
  } finally { releaseJoin(); releaseLogin() }
})

test('늦은 이전 아이디 중복 확인은 현재 새 아이디의 가입을 승인하지 않음', async ({ page, api }) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let held = false
  await page.route('**/api/users/id-available?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('id') !== 'first-draft') return route.fallback()
    held = true
    await gate
    await route.fallback()
  })
  try {
    await page.goto('/account')
    await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
    await page.getByLabel('아이디', { exact: true }).fill('first-draft')
    await page.getByRole('button', { name: '중복 확인', exact: true }).click()
    await expect.poll(() => held).toBe(true)
    await page.getByLabel('아이디', { exact: true }).fill('second-draft')
    release()
    await expect(page.getByRole('button', { name: '중복 확인', exact: true })).toBeEnabled()
    await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toHaveCount(0)
    await expect(page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true })).toBeDisabled()
    expect(api.calls.filter((call) => call.path === '/users')).toHaveLength(0)
    await page.getByRole('button', { name: '중복 확인', exact: true }).click()
    await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
  } finally { release() }
})

test('가입 후 로그인 실패의 늦은 결과는 이탈한 탐색 경로에 계정 폼을 열지 않음', async ({ page, api }) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let pending = false
  await page.route('**/api/auth/login', async (route) => {
    if (pending) return route.fallback()
    pending = true
    await gate
    await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
  })
  try {
    await prepareJoin(page)
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    await expect.poll(() => pending).toBe(true)
    await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
    release()
    await expect(page.getByRole('alert')).toContainText('회원가입은 완료되었지만')
    await expect(page).toHaveURL('/products')
    await expect(page.locator('.auth-form')).toHaveCount(0)
    await page.getByRole('link', { name: '로그인', exact: true }).click()
    await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('')
    await page.getByLabel('아이디', { exact: true }).fill('recovery-member')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page).toHaveURL('/profile')
    expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/users')).toHaveLength(1)
  } finally { release() }
})

test('390px 웹에서도 가입 완료 뒤 키보드로 비밀번호를 재입력해 로그인 복구', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let attempts = 0
  await page.route('**/api/auth/login', async (route) => {
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await prepareJoin(page)
  await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('회원가입은 완료되었지만')
  await expect(page.getByLabel('아이디', { exact: true })).toHaveAttribute('autocomplete', 'username')
  await expect(page.getByLabel('비밀번호', { exact: true })).toHaveAttribute('autocomplete', 'current-password')
  await expect(page.getByLabel('비밀번호', { exact: true })).toHaveAttribute('maxlength', '100')
  await expect(page.getByLabel('비밀번호', { exact: true })).toBeEnabled()
  await page.getByLabel('비밀번호', { exact: true }).focus()
  await page.keyboard.type('fixture-pass')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/cart')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('가입 후 로그인 복구에서 다른 계정을 선택하면 그 계정 세션과 개인 화면만 표시', async ({ page, api }) => {
  let attempts = 0
  await page.route('**/api/auth/login', async (route) => {
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await prepareJoin(page)
  await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('회원가입은 완료되었지만')
  await page.getByLabel('아이디', { exact: true }).fill('other')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).toHaveURL('/cart')
  await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '마이', exact: true }).click()
  await expect(page.getByRole('heading', { name: '다른회원님의 취향 기록', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '복구흐름회원님의 취향 기록', exact: true })).toHaveCount(0)
  expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/users')).toHaveLength(1)
  expect(api.user.id).toBe('other')
})

for (const rating of [0.5, 4.5]) {
  test(`기존 ${rating}점 후기를 열면 편집 평점도 저장된 값과 일치`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    api.reviews = [{ id: 31, userId: 'member', productId: 901, rating, comment: '소수 평점 시연 후기' }]
    await page.goto('/products/901')
    const row = page.locator('.comment-row').filter({ hasText: '소수 평점 시연 후기' })
    await row.getByRole('button', { name: '수정', exact: true }).click()
    const select = row.locator('.comment-edit-form').getByRole('combobox', { name: '평점', exact: true })
    expect(api.reviews[0].rating).toBe(rating)
    expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
    await test.info().attach('selected-rating', { body: JSON.stringify({ stored: rating, selected: await select.inputValue(), option: await select.locator('option:checked').textContent() }), contentType: 'application/json' })
    await expect(select).toHaveValue(String(rating))
    await expect(select.locator('option:checked')).toHaveText(`${rating}점`)
  })
}

for (const rating of [0.5, 4.5, 2.25]) {
  test(`${rating}점 후기의 본문만 수정하고 정수 평점 뒤 원래 값을 다시 선택`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    api.reviews = [{ id: 41, userId: 'member', productId: 901, rating, comment: '원래 소수 후기' }]
    await page.goto('/products/901')
    const row = page.locator('.comment-row')
    await row.getByRole('button', { name: '수정', exact: true }).click()
    const form = row.locator('.comment-edit-form')
    await form.getByRole('textbox', { name: '후기 내용', exact: true }).fill('본문만 수정한 소수 후기')
    await form.getByRole('button', { name: '저장', exact: true }).click()
    await expect(form).toHaveCount(0)
    expect(api.reviews[0].rating).toBe(rating)
    expect(api.calls.filter((call) => call.method === 'PUT' && call.path === '/comments/41')[0].body).toEqual({ rating, comment: '본문만 수정한 소수 후기' })
    await row.getByRole('button', { name: '수정', exact: true }).click()
    const select = form.getByRole('combobox', { name: '평점', exact: true })
    await select.selectOption('3')
    await expect(select).toHaveValue('3')
    await select.selectOption(String(rating))
    await expect(select).toHaveValue(String(rating))
    await form.getByRole('button', { name: '저장', exact: true }).click()
    await expect(form).toHaveCount(0)
    expect(api.reviews[0].rating).toBe(rating)
    expect(api.calls.filter((call) => call.method === 'PUT' && call.path === '/comments/41').map((call) => call.body.rating)).toEqual([rating, rating])
  })
}

test('후기 편집 중 재연결로 원본 평점이 바뀌어도 시작값과 현재 선택을 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.reviews = [{ id: 42, userId: 'member', productId: 901, rating: 4.5, comment: '재연결 전 후기' }]
  await page.goto('/products/901')
  const row = page.locator('.comment-row')
  await row.getByRole('button', { name: '수정', exact: true }).click()
  const form = row.locator('.comment-edit-form')
  const select = form.getByRole('combobox', { name: '평점', exact: true })
  await form.getByRole('textbox', { name: '후기 내용', exact: true }).fill('저장 전 내 초안')
  const reads = api.calls.filter((call) => call.path === '/products/901/comments').length
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  api.reviews[0] = { ...api.reviews[0], rating: 2.25, comment: '서버에서 바뀐 후기' }
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => api.calls.filter((call) => call.path === '/products/901/comments').length).toBeGreaterThan(reads)
  await expect(row.locator('.badge')).toHaveText('2.3점')
  await expect(select).toHaveValue('4.5')
  await expect(form.getByRole('textbox', { name: '후기 내용', exact: true })).toHaveValue('저장 전 내 초안')
  await select.selectOption('3')
  await select.selectOption('4.5')
  await expect(select).toHaveValue('4.5')
  await expect(select.locator('option[value="2.25"]')).toHaveCount(1)
  await expect(select.locator('option[value="4.5"]')).toHaveCount(1)
  await form.getByRole('button', { name: '취소', exact: true }).click()
  expect(api.reviews[0].rating).toBe(2.25)
  expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
})

test('소수 후기 저장 거절은 선택과 본문을 유지하고 명시적 재시도만 저장', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.reviews = [{ id: 43, userId: 'member', productId: 901, rating: 0.5, comment: '거절 전 후기' }]
  let attempts = 0
  await page.route('**/api/comments/43', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    attempts += 1
    if (attempts === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.goto('/products/901')
  const row = page.locator('.comment-row')
  await row.getByRole('button', { name: '수정', exact: true }).click()
  const form = row.locator('.comment-edit-form')
  await form.getByRole('textbox', { name: '후기 내용', exact: true }).fill('다시 저장할 본문')
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(form.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
  await expect(form.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('0.5')
  await expect(form.getByRole('textbox', { name: '후기 내용', exact: true })).toHaveValue('다시 저장할 본문')
  expect(api.reviews[0].comment).toBe('거절 전 후기')
  expect(attempts).toBe(1)
  await form.getByRole('button', { name: '저장', exact: true }).click()
  await expect(form).toHaveCount(0)
  expect(api.reviews[0]).toMatchObject({ rating: 0.5, comment: '다시 저장할 본문' })
  expect(attempts).toBe(2)
})

test('다른 회원은 소수 후기의 편집 조작을 볼 수 없고 관리자 편집은 저장값을 선택', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'other')
  api.reviews = [{ id: 44, userId: 'member', productId: 901, rating: 4.5, comment: '권한 소수 후기' }]
  await page.goto('/products/901')
  await expect(page.locator('.comment-row').getByRole('button', { name: '수정', exact: true })).toHaveCount(0)
  api.user = api.users.find((user) => user.id === 'admin')
  await page.reload()
  await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).click()
  await expect(page.locator('.comment-edit-form').getByRole('combobox', { name: '평점', exact: true })).toHaveValue('4.5')
  expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
})

test('390px 웹에서 소수 평점을 보존하고 Tab과 Enter로 후기 폼을 저장', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  api.reviews = [{ id: 45, userId: 'member', productId: 901, rating: 4.5, comment: '키보드 소수 후기' }]
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/products/901')
  await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).click()
  const form = page.locator('.comment-edit-form')
  const select = form.getByRole('combobox', { name: '평점', exact: true })
  await select.selectOption('4')
  await select.selectOption('4.5')
  await select.focus()
  await expect(select).toBeFocused()
  await select.press('Tab')
  const text = form.getByRole('textbox', { name: '후기 내용', exact: true })
  await expect(text).toBeFocused()
  await text.fill('키보드로 보존한 후기')
  await text.press('Tab')
  const addTag = form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true })
  await expect(addTag).toBeFocused()
  await addTag.press('Tab')
  const cancel = form.getByRole('button', { name: '취소', exact: true })
  await expect(cancel).toBeFocused()
  await cancel.press('Tab')
  const save = form.getByRole('button', { name: '저장', exact: true })
  await expect(save).toBeFocused()
  await save.press('Enter')
  await expect(form).toHaveCount(0)
  expect(api.reviews[0].rating).toBe(4.5)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const entry of ['first-read', 'refresh']) {
  test(`서버 세션 상실 뒤 profile ${entry}은 재로그인으로 원래 화면에 복귀`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    if (entry === 'first-read') {
      await page.goto('/products')
      await expect(page.locator('.product-card')).toHaveCount(2)
      api.user = null
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '마이', exact: true }).click()
    } else {
      await page.goto('/profile')
      await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
      api.user = null
      await page.getByRole('button', { name: '새로고침', exact: true }).click()
    }
    await expect(page.getByRole('button', { name: /^(다시 로그인|다시 시도)$/ }).first()).toBeVisible()
    const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
    if (await recovery.count()) await recovery.click()
    else {
      const count = api.calls.filter((call) => call.path === '/users/member/profile').length
      await page.getByRole('button', { name: '다시 시도', exact: true }).first().click()
      await expect.poll(() => api.calls.filter((call) => call.path === '/users/member/profile').length).toBeGreaterThan(count)
    }
    await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/profile')
    await page.getByLabel('아이디', { exact: true }).fill('member')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page).toHaveURL('/profile')
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    expect(api.user.id).toBe('member')
  })
}

for (const endpoint of ['profile', 'orders']) {
  test(`현재 ${endpoint} 조회의 단독401도 캐시 내용을 숨기고 명시적 로그인으로 복구`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let attempts = 0
    await page.route(`**/api/users/member/${endpoint}*`, async (route) => {
      attempts += 1
      if (attempts === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      await route.fallback()
    })
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '다시 로그인해 주세요', exact: true })).toBeVisible()
    await expect(page.locator('.profile-hero')).toHaveCount(0)
    await expect(page.locator('.order-list')).toHaveCount(0)
    expect(api.calls.filter((call) => call.path === '/auth/logout')).toHaveLength(0)
    await page.getByRole('button', { name: '다시 로그인', exact: true }).click()
    await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/profile')
    await page.getByLabel('아이디', { exact: true }).fill('member')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toHaveCount(0)
  })
}

for (const status of [403, 500, 503]) {
  test(`profile ${status}는 세션 상실로 처리하지 않고 기존 재시도를 유지`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let attempts = 0
    await page.route('**/api/users/member/profile', async (route) => {
      attempts += 1
      if (attempts === 1) return route.fulfill({ status, json: failure(status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE') })
      await route.fallback()
    })
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '내 정보를 불러오지 못했습니다', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '다시 시도', exact: true }).click()
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/auth/logout' || call.path === '/auth/login')).toHaveLength(0)
    expect(api.user.id).toBe('member')
  })
}

for (const nextId of ['member', 'other']) {
  test(`이전 계정의 늦은profile401은 ${nextId} 새 인증 세대의 복귀를 지우지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let reads = 0, delivered = false
    await page.route('**/api/users/member/profile', async (route) => {
      reads += 1
      if (reads !== 1) return route.fallback()
      await gate
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      delivered = true
    })
    try {
      await page.goto('/profile')
      await expect.poll(() => reads).toBe(1)
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await page.getByLabel('아이디', { exact: true }).fill(nextId)
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
      const expectedName = nextId === 'member' ? '시험회원님의 취향 기록' : '다른회원님의 취향 기록'
      await expect(page.getByRole('heading', { name: expectedName, exact: true })).toBeVisible()
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page.getByRole('heading', { name: expectedName, exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toHaveCount(0)
      expect(api.user.id).toBe(nextId)
      expect(api.calls.filter((call) => call.path === '/auth/logout')).toHaveLength(1)
    } finally { release() }
  })
}

test('명시적 재로그인에서 다른 계정으로 복귀해도 미제출 기기 장바구니와 요청은 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.goto('/products/901')
  await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
  const nav = page.getByRole('navigation', { name: '주요 메뉴' })
  await nav.getByRole('link', { name: /장바구니/ }).click()
  await page.getByLabel('테이블·요청 사항', { exact: true }).fill('미제출 기기 요청')
  await nav.getByRole('link', { name: '마이', exact: true }).click()
  await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
  api.user = null
  await page.getByRole('button', { name: '새로고침', exact: true }).click()
  await page.getByRole('button', { name: '다시 로그인', exact: true }).click()
  await page.getByLabel('아이디', { exact: true }).fill('other')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page.getByRole('heading', { name: '다른회원님의 취향 기록', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toHaveCount(0)
  await nav.getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('1')
  await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue('미제출 기기 요청')
  expect(api.calls.filter((call) => call.path === '/orders' && call.method === 'POST')).toHaveLength(0)
})

test('390px 세션 복귀 버튼과 로그인은 Enter로 동작하고 원래 query를 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/profile?from=session-check')
  await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
  api.user = null
  await page.getByRole('button', { name: '새로고침', exact: true }).click()
  const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
  await recovery.focus()
  await expect(recovery).toBeFocused()
  await recovery.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/profile?from=session-check')
  await page.getByLabel('아이디', { exact: true }).fill('member')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.getByLabel('비밀번호', { exact: true }).press('Enter')
  await expect(page).toHaveURL('/profile?from=session-check')
  await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('현재401의 재연결 조회가 진행 중이면 복구 전환을 기다리고 성공 결과를 유지', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let reads = 0, release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/member/profile', async (route) => {
    reads += 1
    if (reads === 2) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    if (reads === 3) await gate
    await route.fallback()
  })
  try {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '새로고침', exact: true }).click()
    const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
    await expect(recovery).toBeEnabled()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => reads).toBe(3)
    await expect(recovery).toBeDisabled()
    await expect(page.locator('.profile-hero')).toHaveCount(0)
    release()
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    await expect(recovery).toHaveCount(0)
    expect(api.user.id).toBe('member')
    expect(api.calls.filter((call) => call.path === '/auth/logout' || call.path === '/auth/login')).toHaveLength(0)
  } finally { release() }
})

for (const outcome of ['401', '503', 'success']) {
  test(`cold401 재검증의 ${outcome}까지 다른 개인 캐시를 차폐하고 성공만 복원`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'member')
    let reads = 0, release
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/users/member/profile', async (route) => {
      reads += 1
      if (reads === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      if (reads === 2) {
        await gate
        if (outcome !== 'success') return route.fulfill({ status: Number(outcome), json: failure(outcome === '401' ? 'UNAUTHORIZED' : 'SERVICE_UNAVAILABLE') })
      }
      await route.fallback()
    })
    try {
      await page.goto('/profile')
      const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
      await expect(recovery).toBeEnabled()
      await expect.poll(() => api.calls.filter((call) => call.path === '/users/member/orders').length).toBe(1)
      await page.evaluate(() => window.dispatchEvent(new Event('offline')))
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect.poll(() => reads).toBe(2)
      await expect(recovery).toBeDisabled()
      await expect(page.getByRole('heading', { name: '주문 내역', exact: true })).toHaveCount(0)
      await expect(page.locator('.profile-hero')).toHaveCount(0)
      if (outcome === '401') {
        await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
        await expect(page.locator('.product-card')).toHaveCount(2)
        await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '마이', exact: true }).click()
        await expect(recovery).toBeDisabled()
        await expect(page.getByRole('heading', { name: '주문 내역', exact: true })).toHaveCount(0)
      }
      release()
      if (outcome === 'success') {
        await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
        await expect(page.getByRole('heading', { name: '주문 내역', exact: true })).toBeVisible()
        await expect(recovery).toHaveCount(0)
        expect(api.calls.filter((call) => call.path === '/auth/login' || call.path === '/auth/logout')).toHaveLength(0)
      } else {
        await expect(recovery).toBeEnabled()
        await expect(page.getByRole('heading', { name: '주문 내역', exact: true })).toHaveCount(0)
        await recovery.click()
        await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/profile')
        await page.getByLabel('아이디', { exact: true }).fill('member')
        await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
        await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
        await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
      }
    } finally { release() }
  })
}

test('cold401 뒤 offline 재진입의 paused 읽기도 개인 내용을 숨기고 online 성공으로 복구', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'member')
  let reads = 0, release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/member/profile', async (route) => {
    reads += 1
    if (reads === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    if (reads === 2) await gate
    await route.fallback()
  })
  try {
    const nav = page.getByRole('navigation', { name: '주요 메뉴' })
    await page.goto('/products')
    await expect(page.locator('.product-card')).toHaveCount(2)
    await nav.getByRole('link', { name: '마이', exact: true }).click()
    const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
    await expect(recovery).toBeEnabled()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await nav.getByRole('link', { name: '전체 주류', exact: true }).click()
    await expect(page.locator('.product-card')).toHaveCount(2)
    await nav.getByRole('link', { name: '마이', exact: true }).click()
    await expect(recovery).toBeDisabled()
    await expect(page.getByRole('heading', { name: '주문 내역', exact: true })).toHaveCount(0)
    expect(reads).toBe(1)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => reads).toBe(2)
    await expect(recovery).toBeDisabled()
    release()
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    await expect(recovery).toHaveCount(0)
    expect(api.calls.filter((call) => call.path === '/auth/login' || call.path === '/auth/logout')).toHaveLength(0)
  } finally { release() }
})

for (const tab of ['products', 'markets']) {
  test(`관리자 ${tab}의 기존 유효 소수값은 이름만 바꿔도 원값으로 저장`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog[0] = { ...api.catalog[0], abv: 6.25, img: 'technical-fixture.webp' }
    api.markets.push({ id: 921, name: '정밀도 시연매장', latitude: 37.1234567, longitude: 127.7654321, image: '' })
    const original = tab === 'products' ? api.catalog[0] : api.markets[0]
    const changedName = original.name + ' 수정'
    await page.goto(`/admin?tab=${tab}&page=1`)
    await page.locator('.table-row').filter({ hasText: original.name }).getByRole('button', { name: '편집', exact: true }).click()
    const form = page.locator('.admin-form')
    await form.getByLabel(tab === 'products' ? '상품명' : '매장명', { exact: true }).fill(changedName)
    for (const [label, value] of tab === 'products' ? [['도수', '6.25']] : [['위도', '37.1234567'], ['경도', '127.7654321']]) {
      const input = form.getByLabel(label, { exact: true })
      await expect(input).toHaveValue(value)
      expect(await input.evaluate((node) => node.validity.stepMismatch)).toBe(false)
    }
    expect(await form.evaluate((node) => node.checkValidity())).toBe(true)
    await form.getByRole('button', { name: '변경 저장', exact: true }).click()
    const updated = page.locator('.table-row').filter({ hasText: changedName })
    await expect(updated).toBeVisible()
    const put = api.calls.filter((call) => call.path === `/admin/${tab}/${original.id}` && call.method === 'PUT')
    expect(put).toHaveLength(1)
    expect(put[0].body).toMatchObject(tab === 'products' ? { abv: 6.25 } : { latitude: 37.1234567, longitude: 127.7654321 })
    await updated.getByRole('button', { name: '편집', exact: true }).click()
    await expect(form.getByLabel(tab === 'products' ? '도수' : '위도', { exact: true })).toHaveValue(tab === 'products' ? '6.25' : '37.1234567')
  })
}

test('관리자 소수 도수 생성은 범위·정수 가격을 유지하고 거절 뒤 원값으로 재제출', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let writes = 0
  await page.route('**/api/admin/products', async (route) => {
    if (route.request().method() === 'POST' && ++writes === 1)
      return route.fulfill({ status: 400, json: { data: null, message: null, error: { code: 'VALIDATION_FAILED', message: '시연 거절', fields: { abv: '입력을 다시 확인해 주세요.' } } } })
    await route.fallback()
  })
  await page.goto('/admin?tab=products&page=1')
  const form = page.locator('.admin-form')
  await form.getByLabel('상품명', { exact: true }).fill('소수 도수 생성시연')
  await form.getByLabel('주종', { exact: true }).selectOption('탁주')
  const price = form.getByLabel('가격', { exact: true })
  await price.fill('6000')
  await form.getByLabel('이미지 파일명', { exact: true }).fill('technical-fixture.webp')
  const abv = form.getByLabel('도수', { exact: true })
  const create = form.getByRole('button', { name: '상품 등록', exact: true })
  await expect(abv).toHaveValue('')
  await create.focus()
  await create.press('Enter')
  await expect(abv).toBeFocused()
  expect(writes).toBe(0)
  await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('소수 도수 생성시연')
  await expect(price).toHaveValue('6000')
  for (const value of ['-0.01', '100.01', '']) {
    await abv.fill(value)
    expect(await form.evaluate((node) => node.checkValidity())).toBe(false)
    await create.click()
    expect(writes).toBe(0)
  }
  for (const value of ['0', '100']) {
    await abv.fill(value)
    expect(await abv.evaluate((node) => node.validity.valid)).toBe(true)
  }
  await abv.fill('7.125')
  for (const value of ['0', '6000.5']) {
    await price.fill(value)
    expect(await form.evaluate((node) => node.checkValidity())).toBe(false)
    await create.click()
    expect(writes).toBe(0)
  }
  await price.fill('6000')
  await create.click()
  await expect(page.getByRole('alert')).toContainText('입력을 다시 확인해 주세요.')
  await expect(abv).toHaveValue('7.125')
  await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('소수 도수 생성시연')
  await create.click()
  await expect(page.locator('.table-row').filter({ hasText: '소수 도수 생성시연' })).toBeVisible()
  expect(writes).toBe(2)
  expect(api.catalog.find((product) => product.name === '소수 도수 생성시연').abv).toBe(7.125)
})

test('390px 관리자 좌표 생성은 범위와 필수를 유지하며 Enter로 소수 원값 전송', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/admin?tab=markets&page=1')
  const form = page.locator('.admin-form')
  await form.getByLabel('매장명', { exact: true }).fill('소수 좌표 생성시연')
  const latitude = form.getByLabel('위도', { exact: true })
  const longitude = form.getByLabel('경도', { exact: true })
  const create = form.getByRole('button', { name: '매장 등록', exact: true })
  for (const [input, values] of [[latitude, ['-90.0000001', '90.0000001', '']], [longitude, ['-180.0000001', '180.0000001', '']]]) {
    for (const value of values) {
      await input.fill(value)
      expect(await form.evaluate((node) => node.checkValidity())).toBe(false)
      await create.click()
      expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/admin/markets')).toHaveLength(0)
    }
    await input.fill('0')
  }
  for (const value of ['-90', '90']) { await latitude.fill(value); expect(await latitude.evaluate((node) => node.validity.valid)).toBe(true) }
  for (const value of ['-180', '180']) { await longitude.fill(value); expect(await longitude.evaluate((node) => node.validity.valid)).toBe(true) }
  await latitude.fill('-37.123456789')
  await longitude.fill('127.765432123')
  await create.focus()
  await expect(create).toBeFocused()
  await create.press('Enter')
  await expect(page.locator('.table-row').filter({ hasText: '소수 좌표 생성시연' })).toBeVisible()
  const writes = api.calls.filter((call) => call.method === 'POST' && call.path === '/admin/markets')
  expect(writes).toHaveLength(1)
  expect(writes[0].body).toMatchObject({ latitude: -37.123456789, longitude: 127.765432123 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const mode of ['login', 'join']) {
  test(`${mode} 성공이 늦게 도착해도 새로 선택한 상품 목록을 옛redirect로 바꾸지 않음`, async ({ page, api }) => {
    let release, committed = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/auth/login', async (route) => {
      committed = true
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/account?redirect=/cart')
      if (mode === 'join') await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
      await page.getByLabel('아이디', { exact: true }).fill(mode === 'login' ? 'member' : 'route-joiner')
      if (mode === 'join') {
        await page.getByRole('button', { name: '중복 확인', exact: true }).click()
        await expect(page.getByText('사용할 수 있는 아이디입니다.', { exact: true })).toBeVisible()
        await page.getByLabel('이름', { exact: true }).fill('경로 시연회원')
      }
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: mode === 'login' ? '로그인' : '회원가입', exact: true }).click()
      await expect.poll(() => committed).toBe(true)
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
      await expect(page.locator('.product-card')).toHaveCount(2)
      release()
      await expect(page.locator('.user-name')).toHaveText((mode === 'login' ? '시험회원' : '경로 시연회원') + '님')
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page).toHaveURL('/products')
      expect(api.user.id).toBe(mode === 'login' ? 'member' : 'route-joiner')
      expect(api.calls.filter((call) => call.path === '/auth/login' && call.method === 'POST')).toHaveLength(1)
      expect(api.calls.filter((call) => call.path === '/users' && call.method === 'POST')).toHaveLength(mode === 'join' ? 1 : 0)
    } finally { release() }
  })
}

for (const reentry of ['same-url', 'new-target']) {
  test(`${reentry} 계정 재진입의 현재 redirect는 이전 로그인 제출 목적지에 덮이지 않음`, async ({ page, api }) => {
    let release, started = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/auth/login', async (route) => {
      started = true
      await gate
      await route.fallback()
    })
    try {
      await page.goto('/account?redirect=/cart')
      await page.getByLabel('아이디', { exact: true }).fill('member')
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
      await expect.poll(() => started).toBe(true)
      const nav = page.getByRole('navigation', { name: '주요 메뉴' })
      await nav.getByRole('link', { name: '전체 주류', exact: true }).click()
      if (reentry === 'same-url') await page.goBack()
      else {
        await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
        await page.locator('.login-prompt').getByRole('link', { name: '로그인', exact: true }).click()
      }
      const target = reentry === 'same-url' ? '/cart' : '/products/901#product-reviews'
      await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === target)
      await expect(page.getByLabel('아이디', { exact: true })).toBeDisabled()
      release()
      await expect(page.locator('.user-name')).toHaveText('시험회원님')
      await expect(page).toHaveURL(target)
      await expect(page.getByRole('heading', { name: reentry === 'same-url' ? '장바구니' : '시험 탁주', exact: true })).toBeVisible()
      if (reentry === 'new-target') await expect(page.locator('#product-reviews')).toBeFocused()
      expect(api.calls.filter((call) => call.path === '/auth/login' && call.method === 'POST')).toHaveLength(1)
    } finally { release() }
  })
}

test('같은 계정 폼에서 redirect만 바꾼 현재 경로는 이전 성공 navigate에 덮이지 않음', async ({ page, api }) => {
  let release, started = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/auth/login', async (route) => { started = true; await gate; await route.fallback() })
  try {
    await page.goto('/account?redirect=/cart')
    await page.getByLabel('아이디', { exact: true }).fill('member')
    await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
    await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect.poll(() => started).toBe(true)
    await page.locator('.user-pill').getByRole('link', { name: '로그인', exact: true }).click()
    await expect(page).toHaveURL('/account')
    await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('member')
    await expect(page.getByLabel('아이디', { exact: true })).toBeDisabled()
    release()
    await expect(page.getByRole('heading', { name: '시험회원님의 취향 기록', exact: true })).toBeVisible()
    await expect(page).toHaveURL('/profile')
    expect(api.calls.filter((call) => call.path === '/auth/login' && call.method === 'POST')).toHaveLength(1)
  } finally { release() }
})

for (const tab of ['products', 'markets', 'users']) {
  test(`관리자 ${tab}의 현재 편집 삭제 성공은 옛ID 저장 폼을 정리`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog[0].img = 'technical-fixture.webp'
    api.markets.push({ id: 921, name: '삭제 편집 매장', latitude: 37.5, longitude: 127.1, image: '' })
    const target = tab === 'products' ? api.catalog[0] : tab === 'markets' ? api.markets[0] : api.users.find((user) => user.id === 'member')
    await page.goto(`/admin?tab=${tab}&page=1`)
    const row = page.locator('.table-row').filter({ hasText: target.name })
    await row.getByRole('button', { name: '편집', exact: true }).click()
    await row.getByRole('button', { name: '삭제', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
    await expect(row).toHaveCount(0)
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '변경 저장', exact: true })).toHaveCount(0)
    if (tab === 'users') await expect(page.locator('.admin-form')).toHaveCount(0)
    else await expect(page.locator('.admin-form').getByLabel(tab === 'products' ? '상품명' : '매장명', { exact: true })).toHaveValue('')
    expect(api.calls.filter((call) => call.path === `/admin/${tab}/${target.id}` && call.method === 'PUT')).toHaveLength(0)
  })

  test(`관리자 ${tab}의 pending 삭제 뒤 재진입 새 입력은 보존하고 죽은ID 저장은 차단`, async ({ page, api }) => {
    if (tab === 'users') await page.setViewportSize({ width: 390, height: 844 })
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog[0].img = 'technical-fixture.webp'
    api.markets.push({ id: 921, name: '삭제 재진입 매장', latitude: 37.5, longitude: 127.1, image: '' })
    const target = tab === 'products' ? api.catalog[0] : tab === 'markets' ? api.markets[0] : api.users.find((user) => user.id === 'member')
    const label = tab === 'products' ? '상품' : tab === 'markets' ? '매장' : '회원'
    const inputLabel = tab === 'products' ? '상품명' : tab === 'markets' ? '매장명' : '이름'
    let release, started = false, delivered = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route(`**/api/admin/${tab}/${target.id}`, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      started = true
      await gate
      await route.fallback()
      delivered = true
    })
    try {
      await page.goto('/admin?tab=orders&page=1')
      const tabs = page.getByRole('navigation', { name: '관리 메뉴' })
      await tabs.getByRole('button', { name: label, exact: true }).click()
      const row = page.locator('.table-row').filter({ hasText: target.name })
      await row.getByRole('button', { name: '편집', exact: true }).click()
      await row.getByRole('button', { name: '삭제', exact: true }).press('Enter')
      await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).press('Enter')
      await expect.poll(() => started).toBe(true)
      await page.goBack()
      await expect(page).toHaveURL('/admin?tab=orders&page=1')
      await tabs.getByRole('button', { name: label, exact: true }).click()
      await row.getByRole('button', { name: '편집', exact: true }).click()
      const form = page.locator('.admin-form')
      const input = form.getByLabel(inputLabel, { exact: true })
      await input.fill('보존할 새 입력')
      await expect(input).toBeFocused()
      release()
      await expect.poll(() => delivered).toBe(true)
      await expect(row).toHaveCount(0)
      await expect(input).toHaveValue('보존할 새 입력')
      await expect(input).toBeFocused()
      await expect(form.getByRole('button', { name: '저장할 수 없음', exact: true })).toBeDisabled()
      await expect(form).toContainText('이 항목은 삭제되어 저장할 수 없습니다.')
      await form.evaluate((node) => node.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      expect(api.calls.filter((call) => call.path === `/admin/${tab}/${target.id}` && call.method === 'PUT')).toHaveLength(0)
      await form.getByRole('button', { name: '편집 취소', exact: true }).click()
      if (tab === 'users') await expect(form).toHaveCount(0)
      else await expect(form.getByLabel(inputLabel, { exact: true })).toHaveValue('')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    } finally { release() }
  })
}

for (const editingOther of [false, true]) {
  test(`삭제할 상품과 무관한 ${editingOther ? '다른 편집' : '새 작성'} 초안은 그대로 유지`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.catalog.forEach((item) => { item.img = 'technical-fixture.webp' })
    await page.goto('/admin?tab=products&page=1')
    if (editingOther) await page.locator('.table-row').filter({ hasText: '시험 사케' }).getByRole('button', { name: '편집', exact: true }).click()
    const form = page.locator('.admin-form')
    await form.getByLabel('상품명', { exact: true }).fill('무관한 입력 보존')
    await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '삭제', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('무관한 입력 보존')
    await expect(form.getByRole('button', { name: editingOther ? '변경 저장' : '상품 등록', exact: true })).toBeEnabled()
    await expect(form.getByRole('button', { name: '저장할 수 없음', exact: true })).toHaveCount(0)
  })
}

for (const width of [390, 1440]) test(`현재 상품 삭제401은 확인창과 편집을 숨기고 재로그인 후 명시적으로만 삭제 ${width}px`, async ({ page, api }) => {
  await page.setViewportSize({ width, height: 900 })
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog[0].img = 'technical-fixture.webp'
  const original = structuredClone(api.catalog)
  let attempts = 0
  await page.route('**/api/admin/products/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    attempts++
    if (!api.user) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    await route.fallback()
  })
  const target = '/admin?tab=products&page=1&return=delete-recovery'
  await page.goto(target)
  const row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
  await row.getByRole('button', { name: '편집', exact: true }).click()
  await page.getByLabel('상품명', { exact: true }).fill('아직 저장하지 않은 초안')
  await row.getByRole('button', { name: '삭제', exact: true }).press('Enter')
  api.user = null
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === target)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.locator('.admin-table')).toHaveCount(0)
  await expect(page.locator('.admin-form')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '상품 정보가 삭제되었습니다.' })).toHaveCount(0)
  expect(attempts).toBe(1)
  expect(api.catalog).toEqual(original)
  await loginAdminRecovery(page)
  await expect(page).toHaveURL(target)
  await expect(row).toBeVisible()
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(attempts).toBe(1)
  expect(api.catalog).toEqual(original)
  await row.getByRole('button', { name: '삭제', exact: true }).press('Enter')
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).press('Enter')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(row).toHaveCount(0)
  expect(attempts).toBe(2)
  expect(api.catalog.map((item) => item.id)).toEqual(original.filter((item) => item.id !== 901).map((item) => item.id))
})

for (const status of [403, 503]) test(`삭제 취소와 서버 ${status} 거절은 현재 편집을 유지하고 성공한 명시적 재시도만 정리`, async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog[0].img = 'technical-fixture.webp'
  let attempts = 0
  await page.route('**/api/admin/products/901', async (route) => {
    if (route.request().method() === 'DELETE' && ++attempts === 1) return route.fulfill({ status, json: failure(status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.goto('/admin?tab=products&page=1')
  const row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
  await row.getByRole('button', { name: '편집', exact: true }).click()
  await row.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click()
  expect(attempts).toBe(0)
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('시험 탁주')
  await row.getByRole('button', { name: '삭제', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '삭제', exact: true })).toBeEnabled()
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('시험 탁주')
  await dialog.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('')
  expect(attempts).toBe(2)
})

test('삭제200 뒤 목록 읽기 실패도 죽은 편집은 정리하고 재삭제로 표시하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.catalog[0].img = 'technical-fixture.webp'
  let failRead = false
  await page.route('**/api/products?**', async (route) => {
    if (failRead) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.goto('/admin?tab=products&page=1')
  const row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
  await row.getByRole('button', { name: '편집', exact: true }).click()
  failRead = true
  await row.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(page.getByRole('heading', { name: '상품 정보를 불러오지 못했습니다', exact: true })).toBeVisible()
  await expect(page.getByLabel('상품명', { exact: true })).toHaveValue('')
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(api.calls.filter((call) => call.path === '/admin/products/901' && call.method === 'DELETE')).toHaveLength(1)
  failRead = false
  await page.getByRole('button', { name: '다시 시도', exact: true }).click()
  await expect(page.locator('.table-row').filter({ hasText: '시험 사케' })).toBeVisible()
})

for (const nextAdmin of ['admin', 'admin-other']) {
  for (const status of [200, 401]) test(`이전 삭제 응답${status}은 ${nextAdmin} 새 인증 세대의 폼과 캐시를 지우지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.users.push({ id: 'admin-other', name: '다른 관리자', role: 'ADMIN', stamps: 0 })
    api.catalog[0].img = 'technical-fixture.webp'
    let release, started = false, delivered = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/admin/products/901', async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      started = true
      await gate
      if (status === 401) await route.fulfill({ status, json: failure('UNAUTHORIZED') })
      else await route.fallback()
      delivered = true
    })
    try {
      await page.goto('/admin?tab=orders&page=1')
      await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '상품', exact: true }).click()
      let row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
      await row.getByRole('button', { name: '편집', exact: true }).click()
      await row.getByRole('button', { name: '삭제', exact: true }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
      await expect.poll(() => started).toBe(true)
      await page.goBack()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await page.getByLabel('아이디', { exact: true }).fill(nextAdmin)
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
      await expect(page.getByRole('heading', { name: (nextAdmin === 'admin' ? '관리회원' : '다른 관리자') + '님의 취향 기록', exact: true })).toBeVisible()
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '관리', exact: true }).click()
      row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
      await row.getByRole('button', { name: '편집', exact: true }).click()
      const form = page.locator('.admin-form')
      await form.getByLabel('상품명', { exact: true }).fill('새 로그인의 입력')
      const reads = api.calls.filter((call) => call.path === '/products' && call.method === 'GET').length
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(form.getByLabel('상품명', { exact: true })).toHaveValue('새 로그인의 입력')
      await expect(form.getByRole('button', { name: '변경 저장', exact: true })).toBeEnabled()
      await expect(row).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: '상품 정보가 삭제되었습니다.' })).toHaveCount(0)
      expect(api.calls.filter((call) => call.path === '/products' && call.method === 'GET')).toHaveLength(reads)
    } finally { release() }
  })
}

test('삭제 완료 뒤 같은ID 새 회원을 명시적으로 다시 편집 가능', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.goto('/admin?tab=users&page=1')
  const row = page.locator('.table-row').filter({ hasText: '시험회원' })
  await row.getByRole('button', { name: '편집', exact: true }).click()
  await row.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(row).toHaveCount(0)
  await expect(page.locator('.admin-form')).toHaveCount(0)
  api.users.push({ id: 'member', name: '다시 생성한 회원', role: 'USER', stamps: 0 })
  await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
  const recreated = page.locator('.table-row').filter({ hasText: '다시 생성한 회원' })
  await recreated.getByRole('button', { name: '편집', exact: true }).click()
  const form = page.locator('.admin-form')
  await form.getByLabel('이름', { exact: true }).fill('재생성 후 명시 편집')
  await expect(form.getByRole('button', { name: '변경 저장', exact: true })).toBeEnabled()
  await form.getByRole('button', { name: '변경 저장', exact: true }).click()
  await expect(page.locator('.table-row').filter({ hasText: '재생성 후 명시 편집' })).toBeVisible()
  expect(api.calls.filter((call) => call.path === '/admin/users/member' && call.method === 'PUT')).toHaveLength(1)
})

test('삭제 전 시작된 비활성 목록 응답은 삭제 행을 캐시에 되살리지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let releaseOld, releaseDelete, releaseFresh, reads = 0, deleting = false, deleted = false, oldDelivered = false
  const oldGate = new Promise((done) => { releaseOld = done })
  const deleteGate = new Promise((done) => { releaseDelete = done })
  const freshGate = new Promise((done) => { releaseFresh = done })
  await page.route('**/api/products?**', async (route) => {
    reads += 1
    const read = reads, snapshot = api.catalog.map((item) => ({ ...item }))
    if (read === 2) await oldGate
    if (read >= 3) await freshGate
    await route.fulfill({ json: success(pageOf(snapshot, 20)) })
    if (read === 2) oldDelivered = true
  })
  await page.route('**/api/admin/products/901', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    deleting = true
    await deleteGate
    await route.fallback()
    deleted = true
  })
  try {
    await page.goto('/admin?tab=orders&page=1')
    const tabs = page.getByRole('navigation', { name: '관리 메뉴' })
    await tabs.getByRole('button', { name: '상품', exact: true }).click()
    const row = page.locator('.table-row').filter({ hasText: '시험 탁주' })
    await expect(row).toBeVisible()
    await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
    await expect.poll(() => reads).toBe(2)
    await row.getByRole('button', { name: '삭제', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
    await expect.poll(() => deleting).toBe(true)
    await page.goBack()
    releaseDelete()
    await expect.poll(() => deleted).toBe(true)
    await expect(page.getByRole('status').filter({ hasText: '상품 정보가 삭제되었습니다.' })).toBeVisible()
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    releaseOld()
    await expect.poll(() => oldDelivered).toBe(true)
    await tabs.getByRole('button', { name: '상품', exact: true }).click()
    await expect.poll(() => reads).toBe(3)
    await expect(row).toHaveCount(0)
    releaseFresh()
    await expect(page.locator('.table-row').filter({ hasText: '시험 사케' })).toBeVisible()
  } finally { releaseOld(); releaseDelete(); releaseFresh() }
})

async function guardAdminReads(page, api) {
  await page.route('**/api/admin/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() !== 'GET' || !['/api/admin/users', '/api/admin/orders', '/api/admin/comments'].includes(path)) return route.fallback()
    if (!api.user) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    if (api.user.role !== 'ADMIN') return route.fulfill({ status: 403, json: failure('FORBIDDEN') })
    await route.fallback()
  })
}
async function loginAdminRecovery(page, id = 'admin') {
  await page.getByLabel('아이디', { exact: true }).fill(id)
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
}

for (const width of [390, 1440]) {
  test(`현재 관리자 회원 저장401은 사적 편집을 숨기고 재로그인 후 명시적으로만 저장 ${width}px`, async ({ page, api }) => {
    await page.setViewportSize({ width, height: 900 })
    api.user = api.users.find((user) => user.id === 'admin')
    const member = api.users.find((user) => user.id === 'member')
    const original = { ...member }
    let writes = 0
    await guardAdminReads(page, api)
    await page.route('**/api/admin/users/member', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      writes++
      if (!api.user) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      return route.fallback()
    })
    const target = '/admin?tab=users&page=1&return=session-recovery'
    await page.goto(target)
    await page.locator('.table-row').filter({ hasText: original.name }).getByRole('button', { name: '편집', exact: true }).click()
    let form = page.getByRole('form', { name: '회원 편집', exact: true })
    await form.getByLabel('이름', { exact: true }).fill('다시 확인할 이름')
    await form.getByLabel('스탬프', { exact: true }).fill('13')
    api.user = null
    await form.getByRole('button', { name: '변경 저장', exact: true }).press('Enter')
    await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === target)
    await expect(page.locator('.admin-table')).toHaveCount(0)
    await expect(page.locator('.admin-panel .result-count')).toHaveCount(0)
    await expect(page.getByRole('form', { name: '회원 편집', exact: true })).toHaveCount(0)
    await expect(page.getByText(original.name, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: '회원 정보가 저장되었습니다.' })).toHaveCount(0)
    expect(writes).toBe(1)
    expect(member).toEqual(original)
    await loginAdminRecovery(page)
    await expect(page).toHaveURL(target)
    await expect(page.locator('.table-row').filter({ hasText: original.name })).toBeVisible()
    await expect(page.getByRole('form', { name: '회원 편집', exact: true })).toHaveCount(0)
    expect(writes).toBe(1)
    expect(member).toEqual(original)
    await page.locator('.table-row').filter({ hasText: original.name }).getByRole('button', { name: '편집', exact: true }).press('Enter')
    form = page.getByRole('form', { name: '회원 편집', exact: true })
    await expect(form.getByLabel('이름', { exact: true })).toHaveValue(original.name)
    await form.getByLabel('이름', { exact: true }).fill('명시적으로 저장한 이름')
    await form.getByRole('button', { name: '변경 저장', exact: true }).press('Enter')
    await expect(form).toHaveCount(0)
    await expect(page.locator('.table-row').filter({ hasText: '명시적으로 저장한 이름' })).toBeVisible()
    expect(writes).toBe(2)
  })
}

for (const status of [403, 503]) {
  test(`관리자 회원 저장 ${status}는 세션 만료로 바꾸지 않고 초안과 명시 재시도를 유지`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    let writes = 0
    await page.route('**/api/admin/users/member', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      if (++writes === 1) return route.fulfill({ status, json: failure(status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE') })
      return route.fallback()
    })
    const target = '/admin?tab=users&page=1&return=retry'
    await page.goto(target)
    await page.locator('.table-row').filter({ hasText: '시험회원' }).getByRole('button', { name: '편집', exact: true }).click()
    const form = page.getByRole('form', { name: '회원 편집', exact: true })
    await form.getByLabel('이름', { exact: true }).fill('실패 뒤 확인한 이름')
    await form.getByLabel('스탬프', { exact: true }).fill('13')
    const save = form.getByRole('button', { name: '변경 저장', exact: true })
    await save.press('Enter')
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL(target)
    await expect(form.getByLabel('이름', { exact: true })).toHaveValue('실패 뒤 확인한 이름')
    await expect(form.getByLabel('스탬프', { exact: true })).toHaveValue('13')
    await expect(save).toBeEnabled()
    expect(api.user.id).toBe('admin')
    expect(writes).toBe(1)
    await save.press('Enter')
    await expect(form).toHaveCount(0)
    await expect(page.locator('.table-row').filter({ hasText: '실패 뒤 확인한 이름' })).toBeVisible()
    expect(writes).toBe(2)
  })
}

for (const nextAdmin of ['admin', 'admin-other']) {
  test(`이전 관리자 저장401은 ${nextAdmin} 새 세대의 편집과 오류 안내를 침범하지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.users.push({ id: 'admin-other', name: '다른 관리자', role: 'ADMIN', stamps: 0 })
    let release, started = false, delivered = false
    const gate = new Promise((resolve) => { release = resolve })
    await page.route('**/api/admin/users/member', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      started = true
      await gate
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      delivered = true
    })
    try {
      await page.goto('/admin?tab=orders&page=1')
      await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '회원', exact: true }).click()
      await page.locator('.table-row').filter({ hasText: '시험회원' }).getByRole('button', { name: '편집', exact: true }).click()
      let form = page.getByRole('form', { name: '회원 편집', exact: true })
      await form.getByLabel('이름', { exact: true }).fill('이전 세대의 미완료 입력')
      await form.getByRole('button', { name: '변경 저장', exact: true }).click()
      await expect.poll(() => started).toBe(true)
      await page.goBack()
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await loginAdminRecovery(page, nextAdmin)
      await expect(page.getByRole('heading', { name: (nextAdmin === 'admin' ? '관리회원' : '다른 관리자') + '님의 취향 기록', exact: true })).toBeVisible()
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '관리', exact: true }).click()
      await page.getByRole('navigation', { name: '관리 메뉴' }).getByRole('button', { name: '회원', exact: true }).click()
      const row = page.locator('.table-row').filter({ hasText: '시험회원' })
      await row.getByRole('button', { name: '편집', exact: true }).click()
      form = page.getByRole('form', { name: '회원 편집', exact: true })
      await form.getByLabel('이름', { exact: true }).fill('새 세대가 작성한 초안')
      const reads = api.calls.filter((call) => call.path === '/admin/users' && call.method === 'GET').length
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(form.getByLabel('이름', { exact: true })).toHaveValue('새 세대가 작성한 초안')
      await expect(form.getByRole('button', { name: '변경 저장', exact: true })).toBeEnabled()
      await expect(row).toBeVisible()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: '회원 정보가 저장되었습니다.' })).toHaveCount(0)
      expect(api.user.id).toBe(nextAdmin)
      expect(api.calls.filter((call) => call.path === '/admin/users' && call.method === 'GET')).toHaveLength(reads)
    } finally { release() }
  })
}

for (const kind of ['users-first', 'orders-refresh']) {
  test(`관리자401 ${kind}는 명시적 로그인 후 원래 private 목록으로 복귀`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.orders = [{ oId: 810, userId: 'cached-customer', completed: 'N', orderType: 'onsite', details: [], totalPrice: null }]
    await guardAdminReads(page, api)
    const target = '/admin?tab=' + (kind === 'users-first' ? 'users' : 'orders') + '&page=1'
    await page.goto(kind === 'users-first' ? '/admin?tab=products&page=1' : target)
    if (kind === 'orders-refresh') await expect(page.getByText('cached-customer', { exact: true })).toBeVisible()
    else await expect(page.locator('.admin-table')).toBeVisible()
    api.user = null
    if (kind === 'users-first') await page.locator('.admin-tabs').getByRole('button', { name: '회원', exact: true }).click()
    else await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
    const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
    await expect(recovery).toBeEnabled()
    await expect(page.locator('.admin-table')).toHaveCount(0)
    await expect(page.locator('.admin-panel .result-count')).toHaveCount(0)
    await expect(page.locator('.admin-form')).toHaveCount(0)
    expect(api.calls.filter((call) => call.path === '/auth/logout')).toHaveLength(0)
    await recovery.click()
    await expect(page).toHaveURL(url => url.pathname === '/account' && url.searchParams.get('redirect') === target)
    await loginAdminRecovery(page)
    await expect(page).toHaveURL(target)
    await expect(page.getByText(kind === 'users-first' ? '시험회원' : 'cached-customer', { exact: true })).toBeVisible()
    expect(api.user.id).toBe('admin')
  })
}

for (const status of [403, 500, 503]) {
  test(`관리자 ${status}는401로 오인하지 않고 일반 재시도를 유지`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    let reads = 0
    await page.route('**/api/admin/users?**', async (route) => {
      reads++
      if (reads === 1) return route.fulfill({ status, json: failure(status === 403 ? 'FORBIDDEN' : 'SERVICE_UNAVAILABLE') })
      await route.fallback()
    })
    await page.goto('/admin?tab=users&page=1')
    await expect(page.getByRole('heading', { name: '회원 정보를 불러오지 못했습니다', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '다시 시도', exact: true }).click()
    await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/auth/login' || call.path === '/auth/logout')).toHaveLength(0)
    expect(api.user.id).toBe('admin')
  })
}

for (const nextId of ['admin', 'admin-next']) {
  test(`늦은 관리자401은 ${nextId} 새 인증의 목록과 편집을 차폐하지 않음`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    api.users.push({ id: 'admin-next', name: '새관리자', role: 'ADMIN', stamps: 0 })
    let release, reads = 0, delivered = false
    const gate = new Promise(resolve => { release = resolve })
    await page.route('**/api/admin/users?**', async (route) => {
      reads++
      if (reads !== 1) return route.fallback()
      await gate
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      delivered = true
    })
    try {
      await page.goto('/admin?tab=users&page=1')
      await expect.poll(() => reads).toBe(1)
      await page.getByRole('button', { name: '로그아웃', exact: true }).click()
      await page.getByRole('link', { name: '로그인', exact: true }).click()
      await loginAdminRecovery(page, nextId)
      await expect(page.getByRole('heading', { name: (nextId === 'admin' ? '관리회원' : '새관리자') + '님의 취향 기록', exact: true })).toBeVisible()
      await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '관리', exact: true }).click()
      await page.locator('.admin-tabs').getByRole('button', { name: '회원', exact: true }).click()
      const row = page.locator('.table-row').filter({ hasText: '시험회원' })
      await row.getByRole('button', { name: '편집', exact: true }).click()
      await page.locator('.admin-form').getByLabel('이름', { exact: true }).fill('새 인증의 미제출 입력')
      release()
      await expect.poll(() => delivered).toBe(true)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await expect(page.locator('.admin-form').getByLabel('이름', { exact: true })).toHaveValue('새 인증의 미제출 입력')
      await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toHaveCount(0)
      expect(api.user.id).toBe(nextId)
      expect(api.calls.filter((call) => call.path === '/admin/users/member' && call.method === 'PUT')).toHaveLength(0)
    } finally { release() }
  })
}

for (const outcome of ['success', '503']) {
  test(`관리자 cold401 재검증의 ${outcome}까지 다른 탭에도 비공개 정보 차폐`, async ({ page, api }) => {
    api.user = api.users.find((user) => user.id === 'admin')
    let release, reads = 0
    const gate = new Promise(resolve => { release = resolve })
    await page.route('**/api/admin/users?**', async (route) => {
      reads++
      if (reads === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
      if (reads === 2) {
        await gate
        if (outcome === '503') return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
      }
      await route.fallback()
    })
    try {
      await page.goto('/admin?tab=users&page=1')
      const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
      await expect(recovery).toBeEnabled()
      await page.evaluate(() => window.dispatchEvent(new Event('offline')))
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect.poll(() => reads).toBe(2)
      await expect(recovery).toBeDisabled()
      await page.locator('.admin-tabs').getByRole('button', { name: '상품', exact: true }).click()
      await expect(page.locator('.admin-form')).toHaveCount(0)
      await expect(page.locator('.admin-table')).toHaveCount(0)
      await expect(recovery).toBeDisabled()
      await page.locator('.admin-tabs').getByRole('button', { name: '회원', exact: true }).click()
      await expect(recovery).toBeDisabled()
      release()
      if (outcome === 'success') {
        await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
        await expect(recovery).toHaveCount(0)
      } else {
        await expect(recovery).toBeEnabled()
        await expect(page.locator('.admin-table')).toHaveCount(0)
      }
      expect(api.calls.filter((call) => call.path === '/auth/login' || call.path === '/auth/logout')).toHaveLength(0)
    } finally { release() }
  })
}

test('관리자401 뒤 offline 재진입의 paused 읽기는 차폐하고 online 성공만 복원', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  let reads = 0, release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/admin/users?**', async (route) => {
    reads++
    if (reads === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    if (reads === 2) await gate
    await route.fallback()
  })
  try {
    await page.goto('/admin?tab=users&page=1')
    const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
    await expect(recovery).toBeEnabled()
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.locator('.admin-tabs').getByRole('button', { name: '상품', exact: true }).click()
    await page.locator('.admin-tabs').getByRole('button', { name: '회원', exact: true }).click()
    await expect(recovery).toBeDisabled()
    await expect(page.locator('.admin-form')).toHaveCount(0)
    await expect(page.locator('.admin-table')).toHaveCount(0)
    expect(reads).toBe(1)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => reads).toBe(2)
    await expect(recovery).toBeDisabled()
    release()
    await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
    await expect(recovery).toHaveCount(0)
  } finally { release() }
})

test('관리자 후기의 단독401은 다른 탭의 캐시와 새 작성 폼도 표시하지 않음', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.goto('/admin?tab=users&page=1')
  await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
  await page.route('**/api/admin/comments?**', route => route.fulfill({ status: 401, json: failure('UNAUTHORIZED') }))
  await page.locator('.admin-tabs').getByRole('button', { name: '댓글', exact: true }).click()
  await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toBeEnabled()
  for (const tab of ['회원', '상품', '매장']) {
    await page.locator('.admin-tabs').getByRole('button', { name: tab, exact: true }).click()
    await expect(page.locator('.admin-table')).toHaveCount(0)
    await expect(page.locator('.admin-form')).toHaveCount(0)
    await expect(page.locator('.admin-panel .result-count')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '다시 로그인', exact: true })).toBeEnabled()
  }
  expect(api.calls.filter(call => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method))).toHaveLength(0)
})

test('관리자 재로그인에서 기기 장바구니와 미제출 주문은 다른 관리자에도 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  api.users.push({ id: 'admin-next', name: '새관리자', role: 'ADMIN', stamps: 0 })
  await guardAdminReads(page, api)
  await page.goto('/products/901')
  await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
  const nav = page.getByRole('navigation', { name: '주요 메뉴' })
  await nav.getByRole('link', { name: /장바구니/ }).click()
  await page.getByLabel('테이블·요청 사항', { exact: true }).fill('관리자 복구의 미제출 요청')
  await nav.getByRole('link', { name: '관리', exact: true }).click()
  await page.locator('.admin-tabs').getByRole('button', { name: '회원', exact: true }).click()
  const row = page.locator('.table-row').filter({ hasText: '시험회원' })
  await row.getByRole('button', { name: '편집', exact: true }).click()
  await page.locator('.admin-form').getByLabel('이름', { exact: true }).fill('이월하지 않을 관리자 초안')
  api.user = null
  await page.getByRole('button', { name: '현재 탭 새로고침', exact: true }).click()
  await page.getByRole('button', { name: '다시 로그인', exact: true }).click()
  await loginAdminRecovery(page, 'admin-next')
  await expect(page).toHaveURL('/admin?tab=users&page=1')
  await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
  await expect(page.locator('.admin-form')).toHaveCount(0)
  await nav.getByRole('link', { name: /장바구니/ }).click()
  await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('1')
  await expect(page.getByLabel('테이블·요청 사항', { exact: true })).toHaveValue('관리자 복구의 미제출 요청')
  expect(api.calls.filter(call => call.path === '/orders' && call.method === 'POST')).toHaveLength(0)
  expect(api.calls.filter(call => call.path === '/admin/users/member' && call.method === 'PUT')).toHaveLength(0)
})

test('390px 관리자 재로그인 Enter는 원래 tab과 추가 query를 보존', async ({ page, api }) => {
  api.user = api.users.find((user) => user.id === 'admin')
  await page.setViewportSize({ width: 390, height: 844 })
  let reads = 0
  await page.route('**/api/admin/users?**', async route => {
    reads++
    if (reads === 1) return route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    await route.fallback()
  })
  const target = '/admin?tab=users&page=1&from=admin-session'
  await page.goto(target)
  const recovery = page.getByRole('button', { name: '다시 로그인', exact: true })
  await recovery.focus()
  await expect(recovery).toBeFocused()
  await recovery.press('Enter')
  await expect(page).toHaveURL(url => url.pathname === '/account' && url.searchParams.get('redirect') === target)
  await page.getByLabel('아이디', { exact: true }).fill('admin')
  await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.getByLabel('비밀번호', { exact: true }).press('Enter')
  await expect(page).toHaveURL(target)
  await expect(page.getByText('시험회원', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

const publicFacts = (productId, overrides = {}) => ({
  ...unknownFeatures(productId),
  volumeMl: 750,
  description: '등록 설명 <b>문자 그대로</b>\n둘째 줄',
  tasteTags: ['grain\nsmoke', '고소함'],
  aromaTags: ['citrus'],
  sourceName: '<script>window.featureSourceExecuted=true</script>',
  sourceUrl: 'https://example.test/facts',
  sourceNote: '<img src=x onerror="window.featureSourceExecuted=true"> 공개 원문',
  ...overrides,
})

test('공개 상품 특성은 원값·mL·단일 태그·출처 텍스트를 보존하고 장바구니 계약은 유지', async ({ page, api }) => {
  api.features[901] = publicFacts(901)
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('750 mL')
  await expect(facts.locator('[data-feature="description"] dd')).toHaveText(api.features[901].description)
  const tags = facts.getByRole('list', { name: '맛 태그', exact: true }).getByRole('listitem')
  await expect(tags).toHaveCount(2)
  expect(await tags.first().textContent()).toBe('grain\nsmoke')
  await expect(facts.locator('[data-feature="source"]')).toContainText(api.features[901].sourceName)
  await expect(facts.locator('[data-feature="note"] dd')).toHaveText(api.features[901].sourceNote)
  await expect(facts.locator('.product-feature-unconfirmed')).toHaveCount(0)
  await expect(facts.locator('script, img, b')).toHaveCount(0)
  expect(await page.evaluate(() => window.featureSourceExecuted)).toBeUndefined()
  const source = facts.getByRole('link', { name: '출처 보기 (새 창)', exact: true })
  await expect(source).toHaveAttribute('href', 'https://example.test/facts')
  await expect(source).toHaveAttribute('target', '_blank')
  await expect(source).toHaveAttribute('rel', 'noopener noreferrer')
  await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pubburi-cart'))).not.toBeNull()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pubburi-cart')))
  expect(saved[0].product).toEqual(products[0])
  expect(api.calls.filter(call => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method))).toHaveLength(0)
})

for (const width of [390, 1440]) {
  test(`공개 상품 특성이 모두 미확인이면 안내 한 줄을 표시 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/products/901')
    const facts = page.getByRole('region', { name: '상품 특성', exact: true })
    await expect(facts.getByText('아직 확인된 상품 특성이 없습니다.', { exact: true })).toBeVisible()
    await expect(facts.getByText('미확인', { exact: true })).toHaveCount(0)
    await expect(facts.locator('dl, .product-feature-unconfirmed')).toHaveCount(0)
    await expect(facts.getByRole('link')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '1개 장바구니에 담기', exact: true })).toBeEnabled()
  })
}

test('공개 검수 빈 태그는 미확인이나 맛 없음으로 바꾸지 않고 출처와 구분', async ({ page, api }) => {
  api.features[901] = { ...unknownFeatures(901), tasteTags: [], aromaTags: [], sourceName: '직접 검수 시연' }
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  for (const field of ['taste', 'aroma']) await expect(facts.locator(`[data-feature="${field}"] dd`)).toHaveText('등록된 태그 없음')
  await expect(facts.locator('.product-feature-row')).toHaveCount(3)
  await expect(facts.locator('.product-feature-unconfirmed')).toHaveText('확인되지 않은 항목은 용량 · 설명 · 출처 메모입니다.')
  await expect(facts.locator('[data-feature="source"] dd')).toHaveText('직접 검수 시연')
  await expect(facts.getByRole('list')).toHaveCount(0)
  await expect(facts.getByText('맛 없음', { exact: true })).toHaveCount(0)
})

test('확인된 빈 태그만 있거나 출처 URL만 있어도 공개 특성에서 확인할 수 있음', async ({ page, api }) => {
  api.features[901] = { ...unknownFeatures(901), tasteTags: [] }
  api.features[902] = { ...unknownFeatures(902), sourceUrl: 'https://example.test/facts' }
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.locator('[data-feature="taste"] dd')).toHaveText('등록된 태그 없음')
  await expect(facts.locator('.product-feature-unconfirmed')).toHaveText('확인되지 않은 항목은 용량 · 설명 · 향 · 출처 · 출처 메모입니다.')
  await page.goto('/products/902')
  await expect(facts.getByRole('link', { name: '출처 보기 (새 창)', exact: true })).toHaveAttribute('href', 'https://example.test/facts')
  await expect(facts.locator('.product-feature-row')).toHaveCount(1)
  await expect(facts.locator('[data-feature="source"] dd')).toHaveText('출처 보기 (새 창)')
  await expect(facts.locator('.product-feature-unconfirmed')).toHaveText('확인되지 않은 항목은 용량 · 설명 · 맛 · 향 · 출처 메모입니다.')
})

test('공개 특성 실패와 재시도는 가격·담기·후기 조회를 막지 않음', async ({ page, api }) => {
  api.features[901] = { ...unknownFeatures(901), volumeMl: 375, sourceName: '직접 검수 시연', sourceUrl: 'https://example.test/facts' }
  await page.setViewportSize({ width: 390, height: 844 })
  let reads = 0
  await page.route('**/api/products/901/features', async route => {
    reads++
    if (reads === 1) return route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    await route.fallback()
  })
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.getByRole('button', { name: '특성 다시 불러오기', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '1개 장바구니에 담기', exact: true })).toBeEnabled()
  await expect(page.getByText('아직 등록된 후기가 없습니다', { exact: true })).toBeVisible()
  await facts.getByRole('button', { name: '특성 다시 불러오기', exact: true }).click()
  await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('375 mL')
  await expect(facts.locator('[data-feature="source"] dd')).toContainText('직접 검수 시연')
  await expect(facts.locator('.product-feature-row')).toHaveCount(2)
  await expect(facts.locator('.product-feature-unconfirmed')).toHaveText('확인되지 않은 항목은 설명 · 맛 · 향 · 출처 메모입니다.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  expect(reads).toBe(2)
  expect(api.calls.filter(call => call.path === '/products/901' && call.method === 'GET')).toHaveLength(1)
})

test('공개 특성 로딩 중에도 원래 상품을 담을 수 있고 완료는 수량을 바꾸지 않음', async ({ page, api }) => {
  api.features[901] = publicFacts(901)
  let release, started = false
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/products/901/features', async route => { started = true; await gate; await route.fallback() })
  try {
    await page.goto('/products/901')
    await expect.poll(() => started).toBe(true)
    const facts = page.getByRole('region', { name: '상품 특성', exact: true })
    await expect(facts.getByText('상품 특성을 불러오는 중입니다.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '1개 장바구니에 담기', exact: true }).click()
    release()
    await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('750 mL')
    await expect(page.getByRole('spinbutton', { name: '시험 탁주 수량', exact: true })).toHaveValue('1')
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pubburi-cart') || 'null')?.[0]?.quantity)).toBe(1)
  } finally { release() }
})

test('이전 상품의 늦은 특성 응답은 현재 다른 상품의 특성과 오류를 덮지 않음', async ({ page, api }) => {
  api.features[901] = publicFacts(901, { description: '이전 상품 설명' })
  api.features[902] = publicFacts(902, { volumeMl: 500, description: '현재 상품 설명' })
  let release, started = false, delivered = false
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/products/901/features', async route => { started = true; await gate; await route.fallback(); delivered = true })
  try {
    await page.goto('/products/901')
    await expect.poll(() => started).toBe(true)
    await page.getByRole('navigation', { name: '주요 메뉴' }).getByRole('link', { name: '전체 주류', exact: true }).click()
    await page.getByRole('link', { name: '시험 사케', exact: true }).click()
    const facts = page.getByRole('region', { name: '상품 특성', exact: true })
    await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('500 mL')
    release()
    await expect.poll(() => delivered).toBe(true)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(facts.locator('[data-feature="description"] dd')).toHaveText('현재 상품 설명')
    await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('500 mL')
    await expect(facts.getByText('이전 상품 설명', { exact: true })).toHaveCount(0)
  } finally { release() }
})

test('특성 응답 productId가 현재 상품과 다르면 다른SKU 정보를 표시하지 않고 재시도', async ({ page }) => {
  let reads = 0
  await page.route('**/api/products/901/features', async route => {
    reads++
    if (reads === 1) return route.fulfill({ json: success(publicFacts(902, { description: '다른SKU 원문' })) })
    await route.fallback()
  })
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.getByRole('button', { name: '특성 다시 불러오기', exact: true })).toBeVisible()
  await expect(facts.getByText('다른SKU 원문', { exact: true })).toHaveCount(0)
  await facts.getByRole('button', { name: '특성 다시 불러오기', exact: true }).click()
  await expect(facts.getByText('아직 확인된 상품 특성이 없습니다.', { exact: true })).toBeVisible()
})

for (const sourceUrl of ['javascript:window.featureSourceExecuted=true', 'https://private-user:private-pass@example.test', '//example.test/source']) {
  test(`공개 특성의 unsafe 출처 URL ${sourceUrl.split(':')[0]}는 탐색이나 원문 노출을 만들지 않음`, async ({ page, api }) => {
    api.features[901] = publicFacts(901, { sourceUrl, sourceName: '검증 출처' })
    await page.goto('/products/901')
    const facts = page.getByRole('region', { name: '상품 특성', exact: true })
    await expect(facts.locator('[data-feature="source"]')).toContainText('출처 링크 미제공')
    await expect(facts.getByRole('link')).toHaveCount(0)
    expect(await facts.textContent()).not.toContain(sourceUrl)
    expect(await facts.textContent()).not.toContain('private-pass')
    expect(await page.evaluate(() => window.featureSourceExecuted)).toBeUndefined()
  })
}

test('390px 공개 특성의 긴 원문·태그·출처와 키보드 링크는 가로 넘침 없이 표시', async ({ page, api }) => {
  api.features[901] = publicFacts(901, { description: '긴설명'.repeat(300), sourceName: '출처이름'.repeat(40), tasteTags: ['하나의긴태그'.repeat(5)], sourceUrl: 'https://example.test/' + 'source'.repeat(100) })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('750 mL')
  const source = facts.getByRole('link', { name: '출처 보기 (새 창)', exact: true })
  await source.focus()
  await expect(source).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('없는 상품은 특성 소비 요청이나 패널을 만들지 않음', async ({ page, api }) => {
  await page.goto('/products/999')
  await expect(page.getByRole('heading', { name: '상품을 찾을 수 없습니다', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '상품 특성', exact: true })).toHaveCount(0)
  expect(api.calls.filter(call => call.path === '/products/999/features')).toHaveLength(0)
})

test('관리자 특성 저장 뒤 공개 상세 재진입은 이전 캐시 대신 새 공개GET 결과를 표시', async ({ page, api }) => {
  api.user = api.users.find(user => user.id === 'admin')
  api.features[901] = publicFacts(901, { sourceName: '시연 출처', sourceNote: null })
  await page.goto('/products/901')
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('750 mL')
  const nav = page.getByRole('navigation', { name: '주요 메뉴' })
  await nav.getByRole('link', { name: '관리', exact: true }).click()
  await page.locator('.table-row').filter({ hasText: '시험 탁주' }).getByRole('button', { name: '특성 편집', exact: true }).click()
  await page.getByLabel('용량 (mL)', { exact: true }).fill('375')
  await page.getByRole('button', { name: '특성 저장', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '시험 탁주 특성이 저장되었습니다.' })).toBeVisible()
  await nav.getByRole('link', { name: '전체 주류', exact: true }).click()
  await page.getByRole('link', { name: '시험 탁주', exact: true }).click()
  await expect(facts.locator('[data-feature="volume"] dd')).toHaveText('375 mL')
})

async function expectReadableDetailName(page, name) {
  const heading = page.getByRole('heading', { name, level: 1, exact: true })
  await expect(heading).toHaveText(name)
  await expect(heading).toBeVisible()
  const geometry = await heading.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const box = element.getBoundingClientRect()
    return {
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      text: [...range.getClientRects()].filter(rect => rect.width > 0).map(rect => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })),
    }
  })
  await test.info().attach('product-detail-layout', { body: JSON.stringify(geometry), contentType: 'application/json' })
  expect(geometry.document).toBeLessThanOrEqual(geometry.viewport)
  expect(geometry.text.length).toBeGreaterThan(0)
  for (const rect of geometry.text) {
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(geometry.viewport)
    // Text glyph extents can slightly exceed their CSS line box.
    expect(rect.top).toBeGreaterThanOrEqual(geometry.box.top - 4)
    expect(rect.bottom).toBeLessThanOrEqual(geometry.box.bottom + 4)
  }
}

test('390px 긴 ASCII 상품명은 상세 그리드를 밀지 않고 전체 제목과 담기·특성을 보존', async ({ page, api }) => {
  const product = { ...products[0], name: 'ci_jpa_h06_public_features' }
  api.catalog[0] = product
  api.features[product.id] = { ...unknownFeatures(product.id), tasteTags: [], aromaTags: [], sourceName: '직접 등록한 시연 출처' }
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/products/' + product.id)
  await expectReadableDetailName(page, product.name)
  await expect(page.locator('.detail-stats').getByText('6,000원', { exact: true })).toBeVisible()
  const facts = page.getByRole('region', { name: '상품 특성', exact: true })
  await expect(facts.getByText('등록된 태그 없음', { exact: true })).toHaveCount(2)
  await expect(facts.getByText('직접 등록한 시연 출처', { exact: true })).toBeVisible()
  const increase = page.locator('.detail-panel').getByRole('button', { name: '수량 늘리기', exact: true })
  await increase.focus()
  await increase.press('Enter')
  await page.getByRole('button', { name: '2개 장바구니에 담기', exact: true }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pubburi-cart'))).not.toBeNull()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pubburi-cart')))
  expect(saved).toHaveLength(1)
  expect(saved[0].product).toEqual(product)
  expect(saved[0].quantity).toBe(2)
  expect(api.calls.filter(call => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(call.method))).toHaveLength(0)
})

for (const width of [320, 720, 721, 980, 1280]) {
  test(`${width}px 허용 길이의 긴 상품명은 생략·클리핑 없이 상세 제목과 이미지 영역에 수용`, async ({ page, api }) => {
    const name = 'PubburiLongProductName'.repeat(5).slice(0, 100)
    api.catalog[0] = { ...products[0], name }
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/products/901')
    await expectReadableDetailName(page, name)
    const image = page.locator('.detail-media img')
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute('alt', '상품 이미지 미등록 — 기본 아이콘')
    await expect(page.locator('.detail-media').getByText('상품 이미지 미등록', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '1개 장바구니에 담기', exact: true })).toBeEnabled()
  })
}

for (const outcome of ['save', 'retry', 'skip', 'owner-change']) {
  test(`가입 선택 취향 확인 후 원래 화면으로 복귀 또는 계정 차폐 (${outcome})`, async ({ page, api }) => {
    let failLogin = outcome === 'retry'
    let failSave = outcome === 'retry'
    await page.route('**/api/auth/login', async (route) => {
      if (!failLogin) return route.fallback()
      failLogin = false
      await route.fulfill({ status: 401, json: failure('UNAUTHORIZED') })
    })
    await page.route('**/api/users/me/preferences', async (route) => {
      if (route.request().method() !== 'PUT' || !failSave) return route.fallback()
      failSave = false
      await route.fulfill({ status: 503, json: failure('SERVICE_UNAVAILABLE') })
    })
    await page.goto('/account?redirect=%2Fcart')
    await page.locator('.segmented').getByRole('button', { name: '회원가입', exact: true }).click()
    await page.getByLabel('아이디', { exact: true }).fill('signup-taste-member')
    await page.getByRole('button', { name: '중복 확인', exact: true }).click()
    await expect(page.getByText('사용할 수 있는 아이디입니다.')).toBeVisible()
    await page.getByLabel('이름', { exact: true }).fill('취향 가입 회원')
    const password = page.getByLabel('비밀번호', { exact: true })
    await password.fill('fixture-pass')
    await page.getByRole('button', { name: '비밀번호 보기', exact: true }).click()
    await expect(password).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: '비밀번호 숨기기', exact: true }).click()
    await expect(password).toHaveAttribute('type', 'password')
    await page.getByRole('group', { name: '선호 주종', exact: true }).getByRole('button', { name: '탁주', exact: true }).click()
    await page.getByRole('group', { name: '선호 도수', exact: true }).getByRole('button', { name: '12%', exact: true }).click()
    await page.locator('.auth-form').getByRole('button', { name: '회원가입', exact: true }).click()
    if (outcome === 'retry') {
      await expect(page.getByText(/회원가입은 완료되었지만 로그인하지 못했습니다/)).toBeVisible()
      await expect(page.getByLabel('아이디', { exact: true })).toHaveValue('signup-taste-member')
      await expect(password).toHaveValue('')
      await password.fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
    }
    await expect(page).toHaveURL('/preferences')
    expect(await page.evaluate(() => window.history.state?.usr)).toEqual({ signupPreferenceReview: true })
    const review = page.getByRole('form', { name: '가입 취향 확인', exact: true })
    await expect(review).toContainText('탁주')
    await expect(review).toContainText('12%')
    expect(api.preferences['signup-taste-member']).toBeUndefined()
    const save = review.getByRole('button', { name: '취향 저장하고 계속', exact: true })
    if (outcome === 'owner-change') {
      api.user = api.users.find((user) => user.id === 'other')
      await save.click()
      await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/preferences')
      expect(api.preferences.other).toBeUndefined()
    } else if (outcome === 'skip') {
      await review.getByRole('button', { name: '지금은 건너뛰기', exact: true }).click()
      await expect(page).toHaveURL('/cart')
    } else {
      await save.click()
      if (outcome === 'retry') {
        await expect(page.getByText('서버에 문제가 발생했습니다. 잠시 후 다시 시도해 주세요.', { exact: true })).toBeVisible()
        await expect(review).toContainText('12%')
        expect(api.preferences['signup-taste-member']).toBeUndefined()
        await save.click()
      }
      await expect(page).toHaveURL('/cart')
      expect(api.preferences['signup-taste-member']).toEqual({
        ...emptyPreference('COMPLETED'),
        softPreferences: { ...emptyPreference().softPreferences, categories: ['탁주'], targetAbvPercent: 12 },
      })
    }
    const writes = api.calls.filter((call) => call.method === 'PUT' && call.path === '/users/me/preferences')
    expect(writes).toHaveLength(outcome === 'save' || outcome === 'retry' ? 1 : 0)
    expect(api.calls.filter((call) => call.method === 'POST' && call.path === '/users')).toHaveLength(1)
  })
}
