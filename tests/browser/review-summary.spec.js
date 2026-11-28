import { expect, test as base } from '@playwright/test'

// Authored review/API examples, separate from real Backend/DB acceptance.
const ok = (data) => ({ data, message: 'ok', error: null })
const error = (code) => ({ data: null, message: null, error: { code, message: code } })
const product = (id) => ({ id, name: `후기 표본 ${id}`, type: '탁주', price: 6000, abv: 6, img: null, orderCount: 0 })
const review = (id, rating, productId = 901) => ({ id, productId, rating, comment: `회원 평가 ${id}`, userId: 'member' })
const pageOf = (items, page, size) => ({ items: items.slice((page - 1) * size, page * size), page, size, total: items.length, totalPages: Math.ceil(items.length / size), hasNext: page * size < items.length })
const test = base.extend({
  reviewsApi: [async ({ page }, use) => {
    const state = { reviews: [], user: { id: 'member', name: '회원', role: 'USER', stamps: 0 }, calls: [], errors: [], unexpected: [], failures: 0, omitSummary: false, summaryOverride: undefined }
    state.response = (url) => {
      const productId = Number(url.pathname.split('/').at(-2)), sort = url.searchParams.get('sort') || 'latest'
      const all = state.reviews.filter((item) => item.productId === productId)
      const items = all.toSorted((a, b) => (sort === 'rating_desc' ? b.rating - a.rating : sort === 'rating_asc' ? a.rating - b.rating : 0) || b.id - a.id)
      const visible = items.map(({ tasteTags, ...item }) => url.searchParams.get('includeTasteTags') === 'true' ? { ...item, tasteTags: tasteTags ?? [] } : item)
      const data = pageOf(visible, Number(url.searchParams.get('page') || 1), Number(url.searchParams.get('size') || 10))
      if (!state.omitSummary && url.searchParams.get('includeSummary') === 'true') data.ratingSummary = state.summaryOverride ?? { count: all.length, average: all.length ? Math.round(all.reduce((sum, item) => sum + item.rating, 0) / all.length * 100) / 100 : null }
      return data
    }
    page.on('pageerror', (err) => state.errors.push(err.message))
    await page.route('**/api/**', async (route) => {
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/users/me/notifications') return route.fulfill({ status: 404, json: { data: null, error: { code: 'NOTIFICATIONS_NOT_SUPPORTED' } } })
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname === '/api/users/me/cart') return route.fulfill({ status: 404, json: { data: null, error: { code: 'CART_NOT_SUPPORTED' } } })
      const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method()
      const body = request.postData() ? request.postDataJSON() : null
      state.calls.push({ path, method, query: Object.fromEntries(url.searchParams), body })
      if (path === '/api/auth/me') return route.fulfill({ status: state.user ? 200 : 401, json: state.user ? ok(state.user) : error('UNAUTHORIZED') })
      if (path === '/api/auth/logout') { state.user = null; return route.fulfill({ json: ok(true) }) }
      if (path === '/api/auth/login') { state.user = { id: body.id, name: body.id, role: 'USER', stamps: 0 }; return route.fulfill({ json: ok(state.user) }) }
      if (path === '/api/products/popular') return route.fulfill({ json: ok([]) })
      if (path === '/api/markets') return route.fulfill({ json: ok(pageOf([], 1, 10)) })
      if (/^\/api\/users\/me\/favorites\/\d+$/.test(path)) return route.fulfill({ json: ok({ productId: Number(path.split('/').at(-1)), favorited: false }) })
      if (/^\/api\/products\/(901|902)$/.test(path)) return route.fulfill({ json: ok(product(Number(path.split('/').at(-1)))) })
      if (/^\/api\/products\/(901|902)\/features$/.test(path)) return route.fulfill({ json: ok({ productId: Number(path.split('/').at(-2)), volumeMl: null, description: null, tasteTags: null, aromaTags: null, sourceName: null, sourceUrl: null, sourceNote: null }) })
      if (/^\/api\/products\/(901|902)\/comments$/.test(path) && method === 'GET') {
        if (state.failures) { state.failures--; return route.fulfill({ status: 503, json: error('SERVICE_UNAVAILABLE') }) }
        return route.fulfill({ json: ok(state.response(url)) })
      }
      if (path === '/api/comments' && method === 'POST') {
        if (!state.user) return route.fulfill({ status: 401, json: error('UNAUTHORIZED') })
        if (!body.comment.trim()) return route.fulfill({ status: 400, json: error('VALIDATION_ERROR') })
        const item = { ...body, tasteTags: (body.tasteTags ?? []).toSorted(), id: Math.max(1000, ...state.reviews.map((item) => item.id)) + 1, userId: state.user.id }
        state.reviews.push(item)
        const { tasteTags, ...legacy } = item
        return route.fulfill({ status: 201, json: ok(legacy) })
      }
      if (/^\/api\/comments\/\d+$/.test(path) && ['PUT', 'DELETE'].includes(method)) {
        if (!state.user) return route.fulfill({ status: 401, json: error('UNAUTHORIZED') })
        if (method === 'PUT' && !body.comment.trim()) return route.fulfill({ status: 400, json: error('VALIDATION_ERROR') })
        const id = Number(path.split('/').at(-1)), item = state.reviews.find((item) => item.id === id)
        if (method === 'PUT') Object.assign(item, body, body.tasteTags ? { tasteTags: body.tasteTags.toSorted() } : {})
        else state.reviews = state.reviews.filter((item) => item.id !== id)
        const { tasteTags, ...legacy } = item
        return route.fulfill({ json: ok(method === 'PUT' ? legacy : true) })
      }
      state.unexpected.push(`${method} ${path}`)
      return route.fulfill({ status: 501, json: error('UNEXPECTED_TEST_REQUEST') })
    })
    await use(state)
    expect(state.errors).toEqual([])
    expect(state.unexpected).toEqual([])
  }, { auto: true }],
})

for (const width of [390, 1440]) test(`후기 공백 본문은 등록·수정 전 안내하고 다른 입력을 보존해 복구 ${width}px`, async ({ page, reviewsApi }) => {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/products/901?from=review-body')
  const create = page.locator('.comment-form'), body = create.getByLabel('후기', { exact: true })
  const submit = create.getByRole('button', { name: '후기 등록', exact: true })
  const posts = () => reviewsApi.calls.filter((call) => call.method === 'POST' && call.path === '/api/comments')
  const puts = () => reviewsApi.calls.filter((call) => call.method === 'PUT')
  await create.getByRole('combobox', { name: '평점', exact: true }).selectOption('4')
  await create.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
  const tag = create.getByLabel('느낀 맛 태그 1', { exact: true })
  await tag.fill('SWEET')
  for (const blank of ['   ', '\u3000', '\u00a0']) {
    await body.fill(blank)
    await submit.press('Enter')
    await expect(body).toHaveAttribute('aria-invalid', 'true')
    await expect(body).toHaveAccessibleName('후기')
    await expect(body).toHaveAccessibleDescription('후기 내용을 입력해 주세요.')
    await expect(body).toBeFocused()
    await expect(body).toHaveValue(blank)
    await expect(create.getByRole('alert')).toHaveText('후기 내용을 입력해 주세요.')
    await expect(create.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('4')
    await expect(tag).toHaveValue('SWEET')
    expect(posts()).toHaveLength(0)
  }
  await create.getByRole('combobox', { name: '평점', exact: true }).selectOption('3')
  await tag.fill('grain')
  await expect(body).toHaveAttribute('aria-invalid', 'true')
  await body.fill('  새로 남긴 후기  ')
  await expect(body).not.toHaveAttribute('aria-invalid')
  await expect(create.getByRole('alert')).toHaveCount(0)
  await submit.press('Enter')
  const row = page.locator('.comment-row')
  await expect(row).toBeVisible()
  expect(posts()).toHaveLength(1)
  expect(posts()[0].body).toEqual({ productId: 901, rating: 3, comment: '새로 남긴 후기', tasteTags: ['grain'] })
  await row.getByRole('button', { name: '수정', exact: true }).press('Enter')
  const edit = row.getByRole('form', { name: '후기 수정', exact: true }), editBody = edit.getByLabel('후기 내용', { exact: true })
  const save = edit.getByRole('button', { name: '저장', exact: true }), editRating = edit.getByRole('combobox', { name: '평점', exact: true })
  for (const blank of ['   ', '\u3000', '\u00a0']) {
    await editBody.fill(blank)
    await save.press('Enter')
    await expect(editBody).toHaveAttribute('aria-invalid', 'true')
    await expect(editBody).toHaveAccessibleName('후기 내용')
    await expect(editBody).toHaveAccessibleDescription('후기 내용을 입력해 주세요.')
    await expect(editBody).toBeFocused()
    await expect(editBody).toHaveValue(blank)
    await expect(edit.getByRole('alert')).toHaveText('후기 내용을 입력해 주세요.')
    await expect(editRating).toHaveValue('3')
    await expect(edit.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('grain')
    expect(puts()).toHaveLength(0)
  }
  await editRating.selectOption('4')
  await edit.getByLabel('느낀 맛 태그 1', { exact: true }).fill('SWEET')
  await expect(editBody).toHaveAttribute('aria-invalid', 'true')
  await editBody.fill('  직접 고친 후기  ')
  await expect(editBody).not.toHaveAttribute('aria-invalid')
  await expect(edit.getByRole('alert')).toHaveCount(0)
  await save.press('Enter')
  await expect(page.locator('.comment-edit-form')).toHaveCount(0)
  await expect(page.locator('.comment-row > p')).toHaveText('직접 고친 후기')
  expect(puts()).toHaveLength(1)
  expect(puts()[0].body).toEqual({ rating: 4, comment: '직접 고친 후기', tasteTags: ['sweet'] })
  await expect(page).toHaveURL('/products/901?from=review-body')
})

test('공백 본문 오류가 있던 후기 편집을 취소하면 원문으로 다시 시작', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 3)]
  await page.goto('/products/901')
  const row = page.locator('.comment-row')
  await row.getByRole('button', { name: '수정', exact: true }).press('Enter')
  await row.getByLabel('후기 내용', { exact: true }).fill('   ')
  await row.getByRole('button', { name: '저장', exact: true }).press('Enter')
  await expect(row.getByRole('alert')).toHaveText('후기 내용을 입력해 주세요.')
  await row.getByRole('button', { name: '취소', exact: true }).press('Enter')
  await row.getByRole('button', { name: '수정', exact: true }).press('Enter')
  await expect(row.getByLabel('후기 내용', { exact: true })).toHaveValue('회원 평가 1')
  await expect(row.getByLabel('후기 내용', { exact: true })).not.toHaveAttribute('aria-invalid')
  await expect(row.getByRole('alert')).toHaveCount(0)
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
})

for (const width of [1280, 390]) test(`전체평균·후기수·평점정렬과 페이지 초기화, ${width}px`, async ({ page, reviewsApi }) => {
  await page.setViewportSize({ width, height: 900 })
  const memberId = 'ci_jpa_0123456789abcdef_member'
  reviewsApi.user = { ...reviewsApi.user, id: memberId }
  reviewsApi.reviews = [0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.555].map((rating, index) => ({ ...review(101 + index, rating), userId: memberId }))
  await page.goto('/products/901')
  await expect(page.getByRole('heading', { name: '회원 후기 12', exact: true })).toBeVisible()
  await expect(page.locator('.review-summary')).toHaveText('평균 2.75점 · 전체 후기 12개')
  await expect(page.locator('.comment-row > p')).toHaveText(Array.from({ length: 10 }, (_, index) => `회원 평가 ${112 - index}`))
  await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true }).click()
  await expect(page.locator('.comment-row > p')).toHaveText(['회원 평가 102', '회원 평가 101'])
  await expect(page.locator('.review-summary')).toHaveText('평균 2.75점 · 전체 후기 12개')
  const order = page.getByRole('combobox', { name: '후기 정렬', exact: true })
  await order.focus(); await expect(order).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('.comment-form').getByRole('combobox', { name: '평점', exact: true })).toBeFocused()
  await order.selectOption('rating_desc')
  await expect(order).toHaveValue('rating_desc')
  await expect(page.getByRole('navigation', { name: 'pagination', exact: true })).toContainText('1 / 2')
  await expect(page.locator('.comment-row > p')).toHaveText(Array.from({ length: 10 }, (_, index) => `회원 평가 ${112 - index}`))
  await order.selectOption('rating_asc')
  await expect(page.locator('.comment-row > p')).toHaveText(Array.from({ length: 10 }, (_, index) => `회원 평가 ${101 + index}`))
  const reads = reviewsApi.calls.filter((call) => call.path.endsWith('/comments') && call.method === 'GET')
  expect(reads.every((call) => call.query.includeSummary === 'true')).toBe(true)
  expect(reads.at(-1).query).toEqual({ page: '1', size: '10', sort: 'rating_asc', includeSummary: 'true', includeTasteTags: 'true' })
  await expect(page.locator('.comment-head strong')).toHaveText(Array.from({ length: 10 }, () => memberId))
  const bounds = await page.locator('.comment-row').evaluateAll((rows) => rows.map((row) => {
    const card = row.getBoundingClientRect(), name = row.querySelector('.comment-head strong').getBoundingClientRect(), badge = row.querySelector('.comment-head > .badge').getBoundingClientRect()
    return { withinCard: name.left >= card.left && name.right <= card.right && badge.left >= card.left && badge.right <= card.right, separated: name.right <= badge.left }
  }))
  expect(bounds.every((row) => row.withinCard && row.separated)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await test.info().attach(`review-summary-${width}`, { body: await page.locator('.comment-box').screenshot(), contentType: 'image/png' })
})

test('평점동률의 서버순서와 소수·legacy범위를 보존하고 전체가 없는 경우만 null로 표시', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 5.555), review(3, 5.555), review(2, 5.555)]
  await page.goto('/products/901')
  await expect(page.locator('.review-summary')).toHaveText('평균 5.56점 · 전체 후기 3개')
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_desc')
  await expect(page.locator('.comment-row > p')).toHaveText(['회원 평가 3', '회원 평가 2', '회원 평가 1'])
  await page.goto('/products/902')
  await expect(page.locator('.review-summary')).toHaveText('아직 등록된 평점이 없습니다. · 전체 후기 0개')
  await expect(page.getByRole('heading', { name: '아직 등록된 후기가 없습니다', exact: true })).toBeVisible()
})

test('실제 0평균은 빈값으로 바꾸지 않고, 등록·수정·삭제 뒤 현재 정렬의 전체집계를 갱신', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 0)]
  await page.goto('/products/901')
  await expect(page.locator('.review-summary')).toHaveText('평균 0점 · 전체 후기 1개')
  await expect(page.locator('.rating-stars')).toHaveText('')
  await expect(page.locator('.rating-stars')).toHaveAttribute('aria-label', '0점')
  await expect(page.locator('.comment-head > .badge')).toHaveText('0.0점')
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  await page.getByLabel('후기', { exact: true }).fill('새 회원 평가')
  await page.locator('.comment-form').getByRole('combobox', { name: '평점', exact: true }).selectOption('5')
  await page.getByRole('button', { name: '후기 등록', exact: true }).click()
  await expect(page.locator('.review-summary')).toHaveText('평균 2.5점 · 전체 후기 2개')
  const old = page.locator('.comment-row').filter({ has: page.getByText('회원 평가 1', { exact: true }) })
  await old.getByRole('button', { name: '수정', exact: true }).click()
  await expect(old.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('0')
  await old.getByRole('combobox', { name: '평점', exact: true }).selectOption('3')
  await old.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.locator('.review-summary')).toHaveText('평균 4점 · 전체 후기 2개')
  await old.getByRole('button', { name: '삭제', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click()
  await expect(page.locator('.review-summary')).toHaveText('평균 5점 · 전체 후기 1개')
  await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toHaveValue('rating_asc')
})

test('양수 소수 평점의 채운 별은 기존 표현을 유지', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 0.25), review(2, 2.75), review(3, 5)]
  await page.goto('/products/901')
  for (const [rating, expected] of [[0.25, '★'], [2.75, '★★★'], [5, '★★★★★']])
    await expect(page.locator(`.rating-stars[aria-label="${rating}점"]`)).toHaveText(expected)
})

test('review-delete-focus: 마지막 페이지 삭제는 앞 페이지와 후기 제목으로 돌아옴', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = Array.from({ length: 11 }, (_, i) => review(i + 1, i === 0 ? 1 : 5))
  await page.goto('/products/901')
  await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true }).click()
  await expect(page.locator('.comment-row > p')).toHaveText(['회원 평가 1'])
  const trigger = page.locator('.comment-row').getByRole('button', { name: '삭제', exact: true })
  await trigger.focus(); await trigger.press('Enter')
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true })
  await confirm.focus(); await confirm.press('Enter')
  await expect(page.locator('.comment-row')).toHaveCount(10)
  await expect(page.locator('.review-summary')).toHaveText('평균 5점 · 전체 후기 10개')
  expect(reviewsApi.calls.filter((call) => call.path.endsWith('/comments') && call.method === 'GET').at(-1).query.page).toBe('1')
  await expect(page.locator('.comment-title h2')).toBeFocused()
  await expect(page.locator('.comment-title h2')).toBeInViewport()
})

for (const width of [1280, 390]) test(`review-delete-focus: 마지막 후기 삭제 뒤 제목에서 다음 키보드 조작을 계속 ${width}px`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 5)]
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/products/901')
  const trigger = page.locator('.comment-row').getByRole('button', { name: '삭제', exact: true })
  await trigger.focus(); await trigger.press('Enter')
  const dialog = page.getByRole('alertdialog'), confirm = dialog.getByRole('button', { name: '삭제', exact: true })
  await confirm.focus(); await confirm.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '아직 등록된 후기가 없습니다', exact: true })).toBeVisible()
  await expect(page.locator('.comment-title h2')).toBeFocused()
  await expect(page.locator('.comment-title h2')).toBeInViewport()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toBeFocused()
})

test('review-delete-focus: 취소와 삭제 거절 후에는 기존 삭제 버튼으로 복귀', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 5)]
  await page.route('**/api/comments/1', (route) => route.fulfill({ status: 503, json: error('SERVICE_UNAVAILABLE') }))
  await page.goto('/products/901')
  const trigger = page.locator('.comment-row').getByRole('button', { name: '삭제', exact: true })
  await trigger.focus(); await trigger.press('Enter')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  const dialog = page.getByRole('alertdialog'), confirm = dialog.getByRole('button', { name: '삭제', exact: true })
  await confirm.focus(); await confirm.press('Enter')
  await expect(page.getByRole('alert')).toBeVisible()
  const cancel = dialog.getByRole('button', { name: '취소', exact: true })
  await expect(cancel).toBeEnabled()
  await cancel.focus(); await cancel.press('Enter')
  await expect(trigger).toBeFocused()
  await expect(page.locator('.comment-row > p')).toHaveText('회원 평가 1')
})

for (const mode of ['other-control', 'same-url', 'route', 'account']) test(`review-delete-focus: 늦은 삭제가 ${mode}의 현재 포커스를 가져가지 않음`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 5)]
  let release, started = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/comments/1', async (route) => {
    reviewsApi.reviews = []
    started = true
    await gate
    await route.fulfill({ json: ok(true) })
  })
  try {
    await page.goto('/products/901')
    const trigger = page.locator('.comment-row').getByRole('button', { name: '삭제', exact: true })
    await trigger.focus(); await trigger.press('Enter')
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true })
    await confirm.focus(); await confirm.press('Enter')
    await expect.poll(() => started).toBe(true)
    let target
    if (mode === 'same-url') {
      await page.evaluate(() => { history.pushState({ key: 'review-delete-new-entry' }, '', location.href); dispatchEvent(new PopStateEvent('popstate')) })
      target = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })
    } else if (mode === 'route' || mode === 'account') {
      await page.evaluate(() => { history.pushState({ key: 'review-delete-next-product' }, '', '/products/902'); dispatchEvent(new PopStateEvent('popstate')) })
      target = page.getByRole('spinbutton', { name: '후기 표본 902 수량', exact: true })
      await expect(target).toBeVisible()
      if (mode === 'account') {
        await page.getByRole('button', { name: '로그아웃', exact: true }).click()
        await expect(page).toHaveURL('/')
        await page.evaluate(() => { history.pushState({ key: 'review-delete-new-account' }, '', '/account?redirect=%2Fproducts%2F901'); dispatchEvent(new PopStateEvent('popstate')) })
        await page.getByLabel('아이디', { exact: true }).fill('next-member')
        await page.getByLabel('비밀번호', { exact: true }).fill('password')
        await page.locator('form.auth-form').getByRole('button', { name: '로그인', exact: true }).click()
        target = page.locator('.comment-form').getByLabel('후기', { exact: true })
      }
    } else target = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })
    await target.focus()
    const response = page.waitForResponse((reply) => new URL(reply.url()).pathname === '/api/comments/1')
    release(); await (await response).finished()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    await expect(target).toBeFocused()
  } finally { release() }
})

test('정렬을 빨리 바꿔도 늦은 이전 응답이 현재 순서/평균을 덮지 않음', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 0), review(2, 5)]
  await page.goto('/products/901')
  await expect(page.locator('.review-summary')).toHaveText('평균 2.5점 · 전체 후기 2개')
  let release, started
  const held = new Promise((resolve) => { release = resolve }), began = new Promise((resolve) => { started = resolve })
  await page.route('**/api/products/901/comments?**', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('sort') !== 'rating_desc') return route.fallback()
    const old = reviewsApi.response(url)
    old.items = old.items.map((item) => ({ ...item, rating: item.id === 2 ? 5 : 4.5 }))
    old.ratingSummary = { count: 2, average: 4.75 }
    started(); await held; return route.fulfill({ json: ok(old) })
  })
  try {
    await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_desc')
    await began
    await expect(page.locator('.review-summary')).toHaveText('전체 평점을 불러오는 중입니다.')
    await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
    await expect(page.locator('.comment-row > p')).toHaveText(['회원 평가 1', '회원 평가 2'])
    const delivered = page.waitForResponse((response) => new URL(response.url()).searchParams.get('sort') === 'rating_desc')
    release(); await delivered; await page.evaluate(() => new Promise(requestAnimationFrame))
    await expect(page.locator('.review-summary')).toHaveText('평균 2.5점 · 전체 후기 2개')
    await expect(page.locator('.comment-row > p')).toHaveText(['회원 평가 1', '회원 평가 2'])
  } finally { release() }
})

test('누락/불일치 집계는 0이나 페이지평균으로 만들지 않고 명시 재확인으로 복구', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 4)]
  reviewsApi.omitSummary = true
  await page.goto('/products/901')
  await expect(page.locator('.review-summary')).toContainText('전체 평점 정보를 확인하지 못했습니다.')
  await expect(page.locator('.review-summary')).not.toContainText('평균 4점')
  await expect(page.locator('.comment-row > p')).toHaveText('회원 평가 1')
  reviewsApi.omitSummary = false; reviewsApi.summaryOverride = { count: 99, average: 5 }
  await page.getByRole('button', { name: '평점 집계 다시 확인', exact: true }).click()
  await expect(page.locator('.review-summary')).toContainText('전체 평점 정보를 확인하지 못했습니다.')
  reviewsApi.summaryOverride = undefined
  await page.getByRole('button', { name: '평점 집계 다시 확인', exact: true }).click()
  await expect(page.locator('.review-summary')).toHaveText('평균 4점 · 전체 후기 1개')
})

for (const width of [390, 1440]) test.describe(`${width}px 후기 복구 안내`, () => {
  test.use({ viewport: { width, height: 900 }, hasTouch: width === 390 })

  test('안내와 재시도 버튼을 분리하고 집계·로그인 상태를 복구', async ({ page, reviewsApi }) => {
    reviewsApi.reviews = [review(1, 4)]
    reviewsApi.omitSummary = true
    let sessionUnavailable = true
    await page.route('**/api/auth/me', (route) => sessionUnavailable
      ? route.fulfill({ status: 503, json: error('SERVICE_UNAVAILABLE') })
      : route.fallback())

    await page.goto('/products/901')
    const section = page.locator('.comment-box')
    const summaryRetry = section.getByRole('button', { name: '평점 집계 다시 확인', exact: true })
    const sessionRetry = section.getByRole('button', { name: '로그인 상태 다시 확인', exact: true })
    const summaryCopy = section.locator('.review-summary p').filter({ hasText: '전체 평점 정보를 확인하지 못했습니다.' })
    const sessionCopy = section.getByRole('status').filter({ hasText: '후기를 쓰려면 현재 로그인 상태를 확인해 주세요.' })
    for (const [copy, button] of [[summaryCopy, summaryRetry], [sessionCopy, sessionRetry]]) {
      await expect(copy).toBeVisible()
      await expect(button).toBeVisible()
      const copyBox = await copy.boundingBox()
      const buttonBox = await button.boundingBox()
      expect(buttonBox.y - (copyBox.y + copyBox.height)).toBeGreaterThanOrEqual(12)
      expect(buttonBox.height).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

    const retry = (button) => width === 390 ? button.tap() : button.press('Enter')
    reviewsApi.omitSummary = false
    await retry(summaryRetry)
    await expect(section.locator('.review-summary')).toHaveText('평균 4점 · 전체 후기 1개')
    await expect(section.locator('.comment-row > p')).toHaveText('회원 평가 1')
    sessionUnavailable = false
    await retry(sessionRetry)
    await expect(section.getByRole('textbox', { name: '후기', exact: true })).toBeVisible()
    expect(reviewsApi.calls.filter(({ path }) => path === '/api/products/901/comments')).toHaveLength(2)
    expect(reviewsApi.calls.filter(({ path }) => path === '/api/auth/me')).toHaveLength(1)
    expect(reviewsApi.calls.every(({ method }) => method === 'GET')).toBe(true)
  })
})

test('현재 정렬의 오류는 이전 집계를 노출하지 않고 초안을 유지한 채 같은 조건으로 재시도', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 3)]
  await page.goto('/products/901')
  await expect(page.locator('.review-summary')).toHaveText('평균 3점 · 전체 후기 1개')
  await page.getByLabel('후기', { exact: true }).fill('아직 제출하지 않은 후기')
  reviewsApi.failures = 1
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  await expect(page.getByRole('heading', { name: '후기를 불러오지 못했습니다', exact: true })).toBeVisible()
  await expect(page.locator('.review-summary')).toHaveText('전체 평점 정보를 불러오지 못했습니다.')
  await expect(page.locator('.comment-row')).toHaveCount(0)
  await expect(page.getByLabel('후기', { exact: true })).toHaveValue('아직 제출하지 않은 후기')
  await page.getByRole('button', { name: '다시 시도', exact: true }).click()
  await expect(page.locator('.review-summary')).toHaveText('평균 3점 · 전체 후기 1개')
  expect(reviewsApi.calls.filter((call) => call.path.endsWith('/comments') && call.method === 'GET').at(-1).query.sort).toBe('rating_asc')
})

for (const width of [1280, 390]) test(`선택 후기 맛 태그를 같은 화면에서 키보드 작성·수정·비움, ${width}px`, async ({ page, reviewsApi }) => {
  await page.setViewportSize({ width, height: 1000 })
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['기존 맛'] }]
  await page.goto('/products/901?from=review-tags')
  const form = page.locator('.comment-form'), add = form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true })
  await expect(form.getByRole('combobox', { name: /확인 상태/ })).toHaveCount(0)
  await form.getByLabel('후기', { exact: true }).fill('내가 느낀 맛')
  await add.focus(); await page.keyboard.press('Enter')
  const first = form.getByLabel('느낀 맛 태그 1', { exact: true })
  await expect(first).toBeFocused(); await first.fill('  SWEET  ')
  await add.click(); await expect(form.getByLabel('느낀 맛 태그 2', { exact: true })).toBeFocused()
  await form.getByLabel('느낀 맛 태그 2', { exact: true }).fill('grain\nsmoke,finish')
  await page.keyboard.press('Tab')
  await expect(form.getByRole('button', { name: '느낀 맛 태그 2 삭제', exact: true })).toBeFocused()
  await form.getByRole('button', { name: '후기 등록', exact: true }).click()
  const row = page.locator('.comment-row').filter({ has: page.getByText('내가 느낀 맛', { exact: true }) })
  await expect(row.getByRole('list', { name: '후기 맛 태그', exact: true }).locator('li')).toHaveText(['grain\nsmoke,finish', 'sweet'])
  await expect(row).toContainText('회원이 느낀 맛')
  expect(reviewsApi.calls.find((call) => call.path === '/api/comments' && call.method === 'POST').body).toEqual({ productId: 901, rating: 5, comment: '내가 느낀 맛', tasteTags: ['sweet', 'grain\nsmoke,finish'] })
  await expect(first).toHaveCount(0)
  await row.getByRole('button', { name: '수정', exact: true }).click()
  const editor = page.locator('.comment-edit-form')
  await editor.getByLabel('느낀 맛 태그 2', { exact: true }).fill('<b>직접 느낀 맛</b>')
  await editor.getByRole('button', { name: '저장', exact: true }).click()
  await expect(row.getByRole('list', { name: '후기 맛 태그', exact: true }).locator('li')).toHaveText(['<b>직접 느낀 맛</b>', 'grain\nsmoke,finish'])
  await expect(row.locator('.review-taste-tags b')).toHaveCount(0)
  await row.getByRole('button', { name: '수정', exact: true }).click()
  await editor.getByRole('button', { name: '느낀 맛 태그 1 삭제', exact: true }).click()
  await expect(editor.getByLabel('느낀 맛 태그 1', { exact: true })).toBeFocused()
  await editor.getByRole('button', { name: '느낀 맛 태그 1 삭제', exact: true }).click()
  await expect(editor.getByRole('button', { name: '느낀 맛 태그 추가', exact: true })).toBeFocused()
  await editor.getByRole('button', { name: '저장', exact: true }).click()
  await expect(row.getByRole('list', { name: '후기 맛 태그', exact: true })).toHaveCount(0)
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT').at(-1).body.tasteTags).toEqual([])
  await expect(page).toHaveURL('/products/901?from=review-tags')
  await expect(page.locator('.review-summary')).toHaveText('평균 3.63점 · 전체 후기 2개')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await test.info().attach(`review-tags-${width}`, { body: await page.locator('.comment-box').screenshot(), contentType: 'image/png' })
})

test('태그 검증·쓰기 오류는 본문과 태그를 보존하고 같은 입력으로 재시도', async ({ page, reviewsApi }) => {
  await page.goto('/products/901')
  const form = page.locator('.comment-form'), add = form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true })
  await form.getByLabel('후기', { exact: true }).fill('실패해도 남을 초안')
  await add.click(); await form.getByLabel('느낀 맛 태그 1', { exact: true }).fill('SWEET')
  await add.click(); await form.getByLabel('느낀 맛 태그 2', { exact: true }).fill(' sweet ')
  await form.getByRole('button', { name: '후기 등록', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('중복')
  expect(reviewsApi.calls.filter((call) => call.method === 'POST' && call.path === '/api/comments')).toHaveLength(0)
  await form.getByRole('button', { name: '느낀 맛 태그 2 삭제', exact: true }).click()
  let fail = true
  await page.route('**/api/comments', async (route) => fail ? route.fulfill({ status: 400, json: error('INVALID_TASTE_TAGS') }) : route.fallback())
  await form.getByRole('button', { name: '후기 등록', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('입력한 내용을 다시 확인해 주세요.')
  await expect(form.getByLabel('후기', { exact: true })).toHaveValue('실패해도 남을 초안')
  await expect(form.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('SWEET')
  fail = false
  await form.getByRole('button', { name: '후기 등록', exact: true }).click()
  await expect(page.locator('.comment-row .review-taste-tags li')).toHaveText('sweet')
})

for (const invalid of [undefined, [null]]) test(`태그 응답 ${JSON.stringify(invalid)}에도 본문만 수정하면 태그를 비우지 않음`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['서버에 보존할 맛'] }]
  await page.route('**/api/products/901/comments?**', async (route) => {
    const data = reviewsApi.response(new URL(route.request().url()))
    for (const item of data.items) {
      if (invalid === undefined) delete item.tasteTags
      else item.tasteTags = invalid
    }
    return route.fulfill({ json: ok(data) })
  })
  await page.goto('/products/901')
  const row = page.locator('.comment-row')
  await expect(row).toContainText('후기 맛 태그를 확인하지 못했습니다.')
  await row.getByRole('button', { name: '수정', exact: true }).click()
  const editor = page.locator('.comment-edit-form')
  await expect(editor).toContainText('태그를 바꾸지 않으면 기존 값을 유지합니다.')
  await editor.getByLabel('후기 내용', { exact: true }).fill('본문만 수정')
  await editor.getByRole('button', { name: '저장', exact: true }).click()
  await expect(row.locator(':scope > p')).toHaveText('본문만 수정')
  expect(reviewsApi.calls.find((call) => call.method === 'PUT').body).toEqual({ rating: 2.25, comment: '본문만 수정' })
  expect(reviewsApi.reviews[0].tasteTags).toEqual(['서버에 보존할 맛'])
})

test('제출 뒤 입력한 새 태그는 늦은 등록 성공이 지우지 않음', async ({ page, reviewsApi }) => {
  await page.goto('/products/901')
  const form = page.locator('.comment-form')
  await form.getByLabel('후기', { exact: true }).fill('먼저 제출')
  await form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
  await form.getByLabel('느낀 맛 태그 1', { exact: true }).fill('first')
  let release, started
  const held = new Promise((resolve) => { release = resolve }), began = new Promise((resolve) => { started = resolve })
  await page.route('**/api/comments', async (route) => { started(); await held; return route.fallback() })
  try {
    await form.getByRole('button', { name: '후기 등록', exact: true }).click(); await began
    await form.getByLabel('느낀 맛 태그 1', { exact: true }).fill('next')
    release()
    await expect(page.locator('.comment-row .review-taste-tags li')).toHaveText('first')
    await expect(form.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('next')
    await expect(form.getByLabel('후기', { exact: true })).toHaveValue('먼저 제출')
  } finally { release() }
})

for (const width of [390, 1440]) for (const operation of ['create', 'edit', 'delete']) test(`후기 ${operation}401은 ${width}px에서 공개 화면을 보존하고 원래 상품에 재로그인해 명시적으로 처리`, async ({ page, reviewsApi }) => {
  const original = { ...review(1, 2.25), tasteTags: ['원래 맛'] }
  reviewsApi.reviews = [original]
  await page.setViewportSize({ width, height: 900 }); await page.goto('/products/901?source=expired-review')
  const form = page.locator('.comment-form'), quantity = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })
  await quantity.fill('2'); await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  if (operation !== 'create') await page.locator('.comment-row').getByRole('button', { name: operation === 'edit' ? '수정' : '삭제', exact: true }).press('Enter')
  const target = operation === 'edit' ? page.locator('.comment-edit-form') : form
  if (operation !== 'delete') {
    await target.getByLabel(operation === 'edit' ? '후기 내용' : '후기', { exact: true }).fill('이전 인증의 비공개 작성 초안')
    await target.getByRole('combobox', { name: '평점', exact: true }).selectOption('4')
    if (operation === 'create') await target.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
    await target.getByLabel('느낀 맛 태그 1', { exact: true }).fill('이전 인증 태그')
  }
  reviewsApi.user = null
  await (operation === 'delete' ? page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }) :
    target.getByRole('button', { name: operation === 'edit' ? '저장' : '후기 등록', exact: true })).press('Enter')
  const login = page.locator('.comment-box .login-prompt').getByRole('link', { name: '로그인', exact: true })
  await expect(login).toBeVisible(); await expect(form).toHaveCount(0)
  await expect(page.locator('.comment-edit-form')).toHaveCount(0); await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('로그인이 필요합니다.')
  await expect(page.getByRole('heading', { name: '후기 표본 901', exact: true })).toBeVisible()
  await expect(page.locator('.comment-row > p')).toHaveText('회원 평가 1')
  await expect(quantity).toHaveValue('2'); await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toHaveValue('rating_asc')
  await expect(page).toHaveURL('/products/901?source=expired-review')
  expect(reviewsApi.reviews).toEqual([{ ...review(1, 2.25), tasteTags: ['원래 맛'] }])
  const writes = () => reviewsApi.calls.filter((call) => call.path.startsWith('/api/comments') && ['POST', 'PUT', 'DELETE'].includes(call.method))
  expect(writes().map((call) => call.method)).toEqual([operation === 'create' ? 'POST' : operation === 'edit' ? 'PUT' : 'DELETE'])
  await page.getByRole('heading', { name: '회원 후기 1', exact: true }).focus(); await page.keyboard.press('Tab')
  await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toBeFocused()
  await page.keyboard.press('Tab'); await expect(login).toBeFocused(); await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === '/account' && url.searchParams.get('redirect') === '/products/901?source=expired-review#product-reviews')
  await page.getByLabel('아이디', { exact: true }).fill('member'); await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).press('Enter')
  await expect(page).toHaveURL('/products/901?source=expired-review#product-reviews')
  await expect(page.getByRole('heading', { name: '회원 후기 1', exact: true })).toBeFocused()
  await expect(form.getByLabel('후기', { exact: true })).toBeInViewport()
  await expect(form.getByLabel('후기', { exact: true })).toHaveValue('')
  await expect(form.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveCount(0)
  expect(writes()).toHaveLength(1)
  if (operation === 'delete') {
    await page.locator('.comment-row').getByRole('button', { name: '삭제', exact: true }).press('Enter')
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).press('Enter')
    await expect(page.getByRole('heading', { name: '아직 등록된 후기가 없습니다', exact: true })).toBeVisible()
  } else {
    if (operation === 'edit') {
      await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).press('Enter')
      await expect(target.getByLabel('후기 내용', { exact: true })).toHaveValue('회원 평가 1')
      await expect(target.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('2.25')
      await expect(target.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('원래 맛')
    }
    await target.getByLabel(operation === 'edit' ? '후기 내용' : '후기', { exact: true }).fill('다시 로그인한 뒤 직접 작성한 후기')
    await target.getByRole('button', { name: operation === 'edit' ? '저장' : '후기 등록', exact: true }).press('Enter')
    await expect(page.locator('.comment-row > p')).toContainText(operation === 'edit' ? ['다시 로그인한 뒤 직접 작성한 후기'] : ['다시 로그인한 뒤 직접 작성한 후기', '회원 평가 1'])
  }
  expect(writes()).toHaveLength(2)
})

test('390px에서 후기 로그인 뒤 같은 상품 후기 제목과 작성 영역으로 돌아온다', async ({ page, reviewsApi }) => {
  reviewsApi.user = null
  reviewsApi.reviews = [review(1, 4)]
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/products/901?source=guest-review')
  const section = page.locator('.comment-box')
  await section.getByRole('link', { name: '로그인', exact: true }).click()
  const login = page.locator('.auth-form')
  await login.getByLabel('아이디', { exact: true }).fill('member')
  await login.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  await login.getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).toHaveURL('/products/901?source=guest-review#product-reviews')
  await expect(section.getByRole('heading', { name: '회원 후기 1', exact: true })).toBeFocused()
  const body = section.getByLabel('후기', { exact: true })
  await expect(body).toBeInViewport()
  await expect(section.locator('.comment-row > p')).toHaveText('회원 평가 1')
  await page.keyboard.press('Tab')
  await expect(section.getByRole('combobox', { name: '후기 정렬', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(section.locator('.comment-form').getByRole('combobox', { name: '평점', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(body).toBeFocused()
  expect(reviewsApi.calls.filter((call) => call.path === '/api/comments' && call.method === 'POST')).toHaveLength(0)
})

for (const interruption of ['이미 옮긴 초점', '먼저 한 클릭', '다른 상품']) test(`늦은 후기 복귀는 ${interruption}을 되돌리지 않음`, async ({ page, reviewsApi }) => {
  reviewsApi.user = null
  await page.goto('/products/901?source=delayed-review')
  await page.locator('.comment-box').getByRole('link', { name: '로그인', exact: true }).press('Enter')
  const login = page.locator('.auth-form')
  await login.getByLabel('아이디', { exact: true }).fill('member')
  await login.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
  let release, started = false, delivered = false
  const hold = new Promise((resolve) => { release = resolve })
  await page.route('**/api/products/901', async (route) => {
    started = true
    await hold
    await route.fallback()
    delivered = true
  })
  try {
    await login.getByRole('button', { name: '로그인', exact: true }).press('Enter')
    await expect(page).toHaveURL('/products/901?source=delayed-review#product-reviews')
    await expect.poll(() => started).toBe(true)
    let focus
    if (interruption === '이미 옮긴 초점') {
      focus = page.locator('.brand')
      await focus.focus()
    } else if (interruption === '먼저 한 클릭') {
      await expect(page.getByRole('status', { name: '상품 상세를 불러오는 중입니다.', exact: true })).toBeVisible()
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      // Use the header gutter so the pointer interaction leaves focus unclaimed.
      await page.getByRole('banner').click({ position: { x: 2, y: 2 } })
      expect(await page.evaluate(() => document.activeElement === document.body && scrollY === 0)).toBe(true)
    } else {
      await page.evaluate(() => {
        history.pushState({ key: 'review-login-other-product' }, '', '/products/902?source=next-review')
        dispatchEvent(new PopStateEvent('popstate'))
      })
      focus = page.getByRole('spinbutton', { name: '후기 표본 902 수량', exact: true })
      await focus.focus()
    }
    release()
    await expect.poll(() => delivered).toBe(true)
    const reviewBody = page.locator('.comment-form').getByLabel('후기', { exact: true })
    await expect(reviewBody).toBeEnabled()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    if (focus) await expect(focus).toBeFocused()
    else expect(await page.evaluate(() => document.activeElement === document.body && scrollY === 0)).toBe(true)
    if (interruption === '다른 상품') await expect(page).toHaveURL('/products/902?source=next-review')
    expect(reviewsApi.calls.filter((call) => call.path === '/api/comments' && call.method === 'POST')).toHaveLength(0)
  } finally { release() }
})

for (const operation of ['edit', 'delete']) test(`후기 ${operation}403은 세션과 편집·대화상자를 유지하고 명시적 재시도로 처리`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['원래 맛'] }]
  await page.goto('/products/901')
  let attempts = 0
  await page.route('**/api/comments/1', (route) => ++attempts === 1 ? route.fulfill({ status: 403, json: error('FORBIDDEN') }) : route.fallback())
  await page.locator('.comment-row').getByRole('button', { name: operation === 'edit' ? '수정' : '삭제', exact: true }).press('Enter')
  const target = operation === 'edit' ? page.locator('.comment-edit-form') : page.getByRole('alertdialog')
  if (operation === 'edit') await target.getByLabel('후기 내용', { exact: true }).fill('권한 거절 뒤 보존할 후기')
  const submit = target.getByRole('button', { name: operation === 'edit' ? '저장' : '삭제', exact: true })
  await submit.press('Enter'); await expect(page.getByRole('alert')).toContainText('권한이 없습니다.')
  await expect(target).toBeVisible(); await expect(submit).toBeEnabled()
  await expect(page.locator('.comment-box .login-prompt')).toHaveCount(0)
  if (operation === 'edit') {
    await expect(target.getByLabel('후기 내용', { exact: true })).toHaveValue('권한 거절 뒤 보존할 후기')
    await expect(target.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('2.25')
    await expect(target.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('원래 맛')
  }
  expect(attempts).toBe(1); expect(reviewsApi.reviews).toEqual([{ ...review(1, 2.25), tasteTags: ['원래 맛'] }])
  await submit.press('Enter')
  if (operation === 'edit') await expect(page.locator('.comment-row > p')).toHaveText('권한 거절 뒤 보존할 후기')
  else await expect(page.getByRole('heading', { name: '아직 등록된 후기가 없습니다', exact: true })).toBeVisible()
  expect(attempts).toBe(2)
})

for (const status of [400, 403, 503]) test(`후기 등록${status}는 세션과 초안을 유지해 수동 재시도`, async ({ page, reviewsApi }) => {
  await page.goto('/products/901')
  let attempts = 0
  await page.route('**/api/comments', (route) => ++attempts === 1 ? route.fulfill({ status, json: error('REQUEST_FAILED') }) : route.fallback())
  const form = page.locator('.comment-form')
  await form.getByLabel('후기', { exact: true }).fill('거절 뒤 보존할 후기')
  await form.getByRole('combobox', { name: '평점', exact: true }).selectOption('3')
  await form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click(); await form.getByLabel('느낀 맛 태그 1', { exact: true }).fill('보존할 맛')
  await form.getByRole('button', { name: '후기 등록', exact: true }).press('Enter')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(form.getByLabel('후기', { exact: true })).toHaveValue('거절 뒤 보존할 후기')
  await expect(form.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('3')
  await expect(form.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('보존할 맛')
  await expect(page.locator('.comment-box .login-prompt')).toHaveCount(0)
  expect(attempts).toBe(1); expect(reviewsApi.reviews).toHaveLength(0)
  await form.getByRole('button', { name: '후기 등록', exact: true }).press('Enter')
  await expect(page.locator('.comment-row > p')).toHaveText('거절 뒤 보존할 후기')
  expect(attempts).toBe(2)
})

for (const operation of ['create', 'edit', 'delete']) for (const departure of ['same-url', 'route', 'same-account', 'other-account', ...(operation === 'edit' ? ['reopened'] : [])]) test(`후기 ${operation}의 늦은401은 ${departure}의 현재 세션·초안·초점을 바꾸지 않음`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 2.25)]
  await page.goto('/products/901?source=late-review')
  const form = page.locator('.comment-form'), editor = page.locator('.comment-edit-form')
  if (operation === 'create') await form.getByLabel('후기', { exact: true }).fill('이전 요청의 입력')
  else {
    await page.locator('.comment-row').getByRole('button', { name: operation === 'edit' ? '수정' : '삭제', exact: true }).press('Enter')
    if (operation === 'edit') await editor.getByLabel('후기 내용', { exact: true }).fill('이전 요청의 입력')
  }
  let release, started = false, delivered = false
  const gate = new Promise((resolve) => { release = resolve })
  await page.route(operation === 'create' ? '**/api/comments' : '**/api/comments/1', async (route) => { started = true; await gate; await route.fulfill({ status: 401, json: error('UNAUTHORIZED') }); delivered = true })
  try {
    await (operation === 'delete' ? page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }) :
      (operation === 'edit' ? editor : form).getByRole('button', { name: operation === 'edit' ? '저장' : '후기 등록', exact: true })).press('Enter')
    await expect.poll(() => started).toBe(true)
    let target
    if (departure === 'same-url') {
      await page.evaluate(() => { history.pushState({ key: 'review-create-same-url' }, '', location.href); dispatchEvent(new PopStateEvent('popstate')) })
      if (operation === 'delete') target = page.getByRole('alertdialog')
      else { target = form.getByLabel('후기', { exact: true }); await target.fill('새 탐색의 입력') }
    } else if (departure === 'route') {
      await page.evaluate(() => { history.pushState({ key: 'review-create-next' }, '', '/products/902'); dispatchEvent(new PopStateEvent('popstate')) })
      target = form.getByLabel('후기', { exact: true }); await target.fill('새 탐색의 입력')
    } else if (departure === 'reopened') {
      await editor.getByRole('button', { name: '취소', exact: true }).press('Enter')
      await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).press('Enter')
      target = editor.getByLabel('후기 내용', { exact: true }); await target.fill('새 탐색의 입력')
    } else {
      if (operation === 'delete') {
        await page.evaluate(() => { history.pushState({ key: 'review-delete-leave' }, '', '/products/902'); dispatchEvent(new PopStateEvent('popstate')) })
        await expect(page.getByRole('alertdialog')).toHaveCount(0)
      }
      await page.getByRole('button', { name: '로그아웃', exact: true }).click(); await expect(page).toHaveURL('/')
      await page.evaluate(() => { history.pushState({ key: 'review-create-relogin' }, '', '/account?redirect=' + encodeURIComponent('/products/901?source=late-review')); dispatchEvent(new PopStateEvent('popstate')) })
      await page.getByLabel('아이디', { exact: true }).fill(departure === 'same-account' ? 'member' : 'other-member')
      await page.getByLabel('비밀번호', { exact: true }).fill('fixture-pass')
      await page.locator('.auth-form').getByRole('button', { name: '로그인', exact: true }).press('Enter')
      target = form.getByLabel('후기', { exact: true }); await target.fill('새 탐색의 입력')
    }
    await target.focus(); release(); await expect.poll(() => delivered).toBe(true)
    await expect(form).toBeVisible(); await expect(target).toBeFocused()
    if (operation === 'delete' && departure === 'same-url') {
      const cancel = target.getByRole('button', { name: '취소', exact: true }); await expect(cancel).toBeEnabled(); await cancel.press('Enter')
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
    } else await expect(target).toHaveValue('새 탐색의 입력')
    await expect(page.getByRole('alert')).toHaveCount(0); await expect(page.locator('.comment-box .login-prompt')).toHaveCount(0)
    expect(reviewsApi.reviews).toEqual([review(1, 2.25)])
  } finally { release() }
})

test('로그아웃 진행 중 후기 초안을 즉시 차폐하고 다른 계정에 복원하지 않음', async ({ page, reviewsApi }) => {
  await page.goto('/products/901?source=private-tags')
  const form = page.locator('.comment-form')
  await form.getByLabel('후기', { exact: true }).fill('이전 계정 초안')
  await form.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
  await form.getByLabel('느낀 맛 태그 1', { exact: true }).fill('private-tag')
  let release, started
  const held = new Promise((resolve) => { release = resolve }), began = new Promise((resolve) => { started = resolve })
  await page.route('**/api/auth/logout', async (route) => { started(); await held; return route.fallback() })
  try {
    await page.getByRole('button', { name: '로그아웃', exact: true }).click(); await began
    await expect(form).toHaveCount(0)
    await expect(page.getByText('private-tag', { exact: true })).toHaveCount(0)
    release(); await expect(page).toHaveURL('/')
    await page.goto('/account?redirect=' + encodeURIComponent('/products/901?source=private-tags'))
    await page.getByLabel('아이디', { exact: true }).fill('another-member')
    await page.getByLabel('비밀번호', { exact: true }).fill('password')
    await page.locator('form').getByRole('button', { name: '로그인', exact: true }).click()
    await expect(form.getByLabel('후기', { exact: true })).toHaveValue('')
    await expect(form.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveCount(0)
    expect(reviewsApi.calls.filter((call) => call.method === 'POST' && call.path === '/api/comments')).toHaveLength(0)
  } finally { release() }
})

test('auth-transition: 기존 본문·편집 초안은 인증 전환에 차폐하고 공개 상태는 보존', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 2.25)]
  await page.goto('/products/901?source=auth-boundary')
  const quantity = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })
  await quantity.fill('3')
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  await page.locator('.comment-form').getByLabel('후기', { exact: true }).fill('계정 소유 본문 초안')
  await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).click()
  await page.locator('.comment-edit-form').getByLabel('후기 내용', { exact: true }).fill('계정 소유 수정 초안')
  let release, started
  const held = new Promise((resolve) => { release = resolve }), began = new Promise((resolve) => { started = resolve })
  await page.route('**/api/auth/logout', async (route) => { started(); await held; return route.fallback() })
  try {
    await page.getByRole('button', { name: '로그아웃', exact: true }).click(); await began
    await expect(page.locator('.comment-form')).toHaveCount(0)
    await expect(page.locator('.comment-edit-form')).toHaveCount(0)
    await expect(quantity).toHaveValue('3')
    await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toHaveValue('rating_asc')
    await expect(page.locator('.review-summary')).toHaveText('평균 2.25점 · 전체 후기 1개')
    await expect(page).toHaveURL('/products/901?source=auth-boundary')
    expect(reviewsApi.calls.filter((call) => ['POST', 'PUT'].includes(call.method) && call.path.startsWith('/api/comments'))).toHaveLength(0)
  } finally { release() }
})

for (const width of [1280, 390]) for (const mode of ['create', 'edit']) for (const status of [200, 503]) test(`P1 후기 ${mode} ${width}px 기록 첫 열기 GET${status}는 같은 인증의 본문·평점·태그 초안을 보존`, async ({ page, reviewsApi: s }) => {
  s.reviews = [{ ...review(1, 4.25), tasteTags: ['기존 맛'] }]
  await page.setViewportSize({ width, height: 900 }); await page.goto('/products/901')
  const target = page.locator(mode === 'create' ? '.comment-form' : '.comment-edit-form')
  if (mode === 'edit') await page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }).click()
  const body = target.getByRole('textbox', { name: mode === 'create' ? '후기' : '후기 내용', exact: true })
  await body.fill('기록을 열기 전에 작성한 미제출 후기')
  await target.getByRole('combobox', { name: '평점', exact: true }).selectOption(mode === 'create' ? '3' : '4.25')
  if (mode === 'create') await target.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
  await target.getByRole('textbox', { name: '느낀 맛 태그 1', exact: true }).fill('작성 중인 맛')
  const quantity = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true }); await quantity.fill('3'); await quantity.press('Tab')
  let release, started = false; const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/users/me/notebook/by-product/901', (route) => route.fulfill({ json: ok(null) }))
  await page.route('**/api/auth/me', async (route) => { if (started) return route.fallback(); started = true; await gate; return status === 503 ? route.fulfill({ status, json: error('SERVICE_UNAVAILABLE') }) : route.fallback() })
  try {
    await page.locator('.notebook-panel summary').click(); await expect.poll(() => started).toBe(true)
    await expect(page.locator('.comment-form')).toHaveCount(0); await expect(page.locator('.comment-edit-form')).toHaveCount(0)
    expect(await page.locator('.comment-box').textContent()).not.toContain('기록을 열기 전에 작성한 미제출 후기')
    release()
    if (status === 503) await page.locator('.notebook-panel').getByRole('button', { name: '기록 로그인 상태 다시 확인', exact: true }).click()
    await expect(body).toHaveValue('기록을 열기 전에 작성한 미제출 후기')
    await expect(target.getByRole('combobox', { name: '평점', exact: true })).toHaveValue(mode === 'create' ? '3' : '4.25')
    await expect(target.getByRole('textbox', { name: '느낀 맛 태그 1', exact: true })).toHaveValue('작성 중인 맛')
    await expect(quantity).toHaveValue('3')
    expect(s.calls.filter((call) => call.path.startsWith('/api/comments') && call.method !== 'GET')).toEqual([])
  } finally { release() }
})

for (const width of [1280, 390]) for (const key of ['Enter', 'Space']) test(`review-edit-keyboard: ${key} 진입과 다음 Tab은 현재 후기 입력으로 연결 ${width}px`, async ({ page, reviewsApi }, info) => {
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['직접 느낀 맛'] }]
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/products/901?from=review-edit-keyboard')
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true })
  await edit.focus(); await edit.press(key)
  const active = () => page.evaluate(() => ({ tag: document.activeElement.tagName, label: document.activeElement.getAttribute('aria-label'), text: document.activeElement.textContent?.trim().slice(0, 70) }))
  const initial = await active()
  await page.keyboard.press('Tab')
  const next = await active()
  await info.attach('review-edit-focus.json', { body: JSON.stringify({ width, key, initial, next }), contentType: 'application/json' })
  expect(initial).toMatchObject({ tag: 'SELECT', label: null })
  await expect(page.locator('.comment-edit-form').getByLabel('후기 내용', { exact: true })).toBeFocused()
  const geometry = await page.locator('.comment-edit-form').getByLabel('후기 내용', { exact: true }).evaluate((field) => {
    const rect = field.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom, header: document.querySelector('.topbar').getBoundingClientRect().bottom, viewport: innerHeight }
  })
  expect(geometry.top).toBeGreaterThanOrEqual(geometry.header)
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewport)
  expect(reviewsApi.calls.filter((call) => ['POST', 'PUT', 'DELETE'].includes(call.method) && call.path.startsWith('/api/comments'))).toEqual([])
})

for (const width of [1280, 390]) test(`review-edit-focus: 키보드 취소·저장 후 현재 후기 조작으로 돌아옴 ${width}px`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['보존할 태그'] }]
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/products/901?from=review-edit-return')
  await page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true }).fill('3')
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true })
  const editor = page.locator('.comment-edit-form')
  await edit.focus(); await edit.press('Enter')
  await editor.getByLabel('후기 내용', { exact: true }).fill('취소할 초안')
  const cancel = editor.getByRole('button', { name: '취소', exact: true })
  await cancel.focus(); await cancel.press('Enter')
  await expect(edit).toBeFocused()
  await expect(page.locator('.comment-row > p')).toHaveText('회원 평가 1')
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  await edit.press('Space')
  await editor.getByLabel('후기 내용', { exact: true }).fill('키보드로 저장한 후기')
  const save = editor.getByRole('button', { name: '저장', exact: true })
  await save.focus(); await save.press('Enter')
  await expect(page.locator('.comment-row > p')).toHaveText('키보드로 저장한 후기')
  await expect(edit).toBeFocused()
  await expect(page.locator('.review-summary')).toHaveText('평균 2.25점 · 전체 후기 1개')
  await expect(page.locator('.review-taste-tags li')).toHaveText('보존할 태그')
  await expect(page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })).toHaveValue('3')
  await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toHaveValue('rating_asc')
  await expect(page).toHaveURL('/products/901?from=review-edit-return')
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([{ rating: 2.25, comment: '키보드로 저장한 후기' }])
})

test('review-edit-focus: 포인터·다른 조작에서의 합성 진입은 입력 focus를 강제하지 않음', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 3)]
  await page.goto('/products/901')
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true })
  await edit.click()
  await expect(page.locator('.comment-edit-form').getByRole('combobox', { name: '평점', exact: true })).not.toBeFocused()
  await page.locator('.comment-edit-form').getByRole('button', { name: '취소', exact: true }).click()
  const quantity = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true })
  await quantity.focus()
  await edit.evaluate((node) => node.click())
  await expect(page.locator('.comment-edit-form')).toBeVisible()
  await expect(quantity).toBeFocused()
})

test('review-edit-focus: 쓰기 거절은 폼·소수평점·태그를 유지하고 키보드 재시도로 복구', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [{ ...review(1, 2.25), tasteTags: ['원래 태그'] }]
  let fail = true
  await page.route('**/api/comments/1', (route) => fail ? route.fulfill({ status: 400, json: error('VALIDATION_FAILED') }) : route.fallback())
  await page.goto('/products/901')
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }), editor = page.locator('.comment-edit-form')
  await edit.focus(); await edit.press('Enter')
  await editor.getByLabel('후기 내용', { exact: true }).fill('거절 뒤 재시도')
  const save = editor.getByRole('button', { name: '저장', exact: true })
  await save.focus(); await save.press('Enter')
  await expect(page.getByRole('alert')).toContainText('입력한 내용을 다시 확인해 주세요.')
  await expect(editor).toBeFocused()
  await expect(editor.getByRole('combobox', { name: '평점', exact: true })).toHaveValue('2.25')
  await expect(editor.getByLabel('느낀 맛 태그 1', { exact: true })).toHaveValue('원래 태그')
  await expect(editor.getByLabel('후기 내용', { exact: true })).toHaveValue('거절 뒤 재시도')
  await editor.press('Tab')
  await expect(editor.getByRole('combobox', { name: '평점', exact: true })).toBeFocused()
  fail = false; await save.focus(); await save.press('Enter')
  await expect(edit).toBeFocused()
  await expect(page.locator('.comment-row > p')).toHaveText('거절 뒤 재시도')
})

test('review-edit-focus: required 입력 검증은 현재 필드에 남고 쓰기 없이 수정·재시도', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = [review(1, 2.25)]
  await page.goto('/products/901')
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }), editor = page.locator('.comment-edit-form')
  await edit.focus(); await edit.press('Enter')
  const body = editor.getByLabel('후기 내용', { exact: true }), save = editor.getByRole('button', { name: '저장', exact: true })
  await body.fill(''); await save.focus(); await save.press('Enter')
  await expect(body).toBeFocused()
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  await body.fill('검증 뒤 저장할 본문')
  await editor.getByRole('button', { name: '느낀 맛 태그 추가', exact: true }).click()
  await save.focus(); await save.press('Enter')
  await expect(editor.getByLabel('느낀 맛 태그 1', { exact: true })).toBeFocused()
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT')).toHaveLength(0)
  await editor.getByRole('button', { name: '느낀 맛 태그 1 삭제', exact: true }).click()
  await save.focus(); await save.press('Enter')
  await expect(edit).toBeFocused()
  expect(reviewsApi.calls.filter((call) => call.method === 'PUT').map((call) => call.body)).toEqual([{ rating: 2.25, comment: '검증 뒤 저장할 본문', tasteTags: [] }])
})

test('review-edit-focus: 저장한 평점으로 현재 페이지를 벗어나면 후기 제목으로 복귀', async ({ page, reviewsApi }) => {
  reviewsApi.reviews = Array.from({ length: 11 }, (_, index) => review(index + 1, index === 0 ? 2.25 : 4.5))
  await page.goto('/products/901')
  await page.getByRole('combobox', { name: '후기 정렬', exact: true }).selectOption('rating_asc')
  const edit = page.locator('.comment-row').filter({ has: page.getByText('회원 평가 11', { exact: true }) }).getByRole('button', { name: '수정', exact: true })
  await edit.focus(); await edit.press('Enter')
  const editor = page.locator('.comment-edit-form')
  await editor.getByRole('combobox', { name: '평점', exact: true }).selectOption('5')
  const save = editor.getByRole('button', { name: '저장', exact: true })
  await save.focus(); await save.press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '회원 후기 11', exact: true })).toBeFocused()
  await expect(page.locator('.comment-row > p')).not.toContainText(['회원 평가 11'])
  await expect(page.getByRole('combobox', { name: '후기 정렬', exact: true })).toHaveValue('rating_asc')
  await expect(page.getByRole('navigation', { name: 'pagination', exact: true })).toContainText('1 / 2')
  expect(reviewsApi.reviews.find((item) => item.id === 11).rating).toBe(5)
})

for (const mode of ['other-control', 'reopened', 'sort', 'page', 'same-url', 'route', 'account']) test(`review-edit-focus: 늦은 저장은 ${mode}의 현재 focus를 가져가지 않음`, async ({ page, reviewsApi }) => {
  reviewsApi.reviews = Array.from({ length: 11 }, (_, index) => ({ ...review(index + 1, index === 0 ? 2.25 : 4.5), tasteTags: ['유지할 태그'] }))
  await page.goto('/products/901')
  await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '다음', exact: true }).click()
  const edit = page.locator('.comment-row').getByRole('button', { name: '수정', exact: true }), editor = page.locator('.comment-edit-form')
  await edit.focus(); await edit.press('Enter')
  await editor.getByLabel('후기 내용', { exact: true }).fill('이미 접수된 수정')
  let release, started
  const held = new Promise((resolve) => { release = resolve }), began = new Promise((resolve) => { started = resolve })
  await page.route('**/api/comments/1', async (route) => {
    const body = route.request().postDataJSON(), item = reviewsApi.reviews.find((item) => item.id === 1)
    Object.assign(item, body)
    reviewsApi.calls.push({ path: '/api/comments/1', method: 'PUT', body })
    const { tasteTags, ...legacy } = item
    started(); await held; return route.fulfill({ json: ok(legacy) })
  })
  const save = editor.getByRole('button', { name: '저장', exact: true })
  try {
    await save.focus(); await save.press('Enter'); await began
    let target
    if (mode === 'reopened') {
      const cancel = editor.getByRole('button', { name: '취소', exact: true })
      await cancel.focus(); await cancel.press('Enter'); await edit.press('Enter')
      target = editor.getByLabel('후기 내용', { exact: true }); await target.fill('새 편집 초안')
    } else if (mode === 'sort') {
      target = page.getByRole('combobox', { name: '후기 정렬', exact: true }); await target.focus(); await target.selectOption('rating_desc')
      await expect(page.getByRole('navigation', { name: 'pagination', exact: true })).toContainText('1 / 2')
    } else if (mode === 'page') {
      await page.getByRole('navigation', { name: 'pagination', exact: true }).getByRole('button', { name: '이전', exact: true }).click()
      target = page.getByRole('combobox', { name: '후기 정렬', exact: true }); await target.focus()
    } else if (mode === 'same-url') {
      await page.evaluate(() => { history.pushState({ key: 'review-focus-same-url' }, '', location.href); dispatchEvent(new PopStateEvent('popstate')) })
      target = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true }); await target.focus()
    } else if (mode === 'route') {
      await page.evaluate(() => { history.pushState({ key: 'review-focus-next' }, '', '/products/902?from=focus-route'); dispatchEvent(new PopStateEvent('popstate')) })
      target = page.getByRole('spinbutton', { name: '후기 표본 902 수량', exact: true }); await target.focus()
    } else if (mode === 'account') {
      await page.getByRole('button', { name: '로그아웃', exact: true }).click(); await expect(page).toHaveURL('/')
      await page.evaluate(() => { history.pushState({ key: 'review-focus-login' }, '', '/account?redirect=%2Fproducts%2F901'); dispatchEvent(new PopStateEvent('popstate')) })
      await page.getByLabel('아이디', { exact: true }).fill('next-member'); await page.getByLabel('비밀번호', { exact: true }).fill('password')
      await page.locator('form').getByRole('button', { name: '로그인', exact: true }).click()
      target = page.locator('.comment-form').getByLabel('후기', { exact: true }); await target.focus()
    } else {
      target = page.getByRole('spinbutton', { name: '후기 표본 901 수량', exact: true }); await target.focus()
    }
    const reads = reviewsApi.calls.filter((call) => call.method === 'GET' && call.path === '/api/products/901/comments').length
    const delivered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/comments/1' && response.request().method() === 'PUT')
    release(); await delivered
    if (mode === 'account') await expect.poll(() => reviewsApi.calls.filter((call) => call.method === 'GET' && call.path === '/api/products/901/comments').length).toBeGreaterThan(reads)
    else await expect(page.getByRole('status').filter({ hasText: '후기가 수정되었습니다.' })).toHaveCount(1)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    await expect(target).toBeFocused()
    if (mode === 'reopened') await expect(target).toHaveValue('새 편집 초안')
    if (mode === 'account') await expect(target).toHaveValue('')
  } finally { release() }
})
