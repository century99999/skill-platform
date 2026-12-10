# k6 压测

本地使用独立项目和独立数据库，避免与日常开发库共用用户、订单或限流状态。首次执行前构建 API。生产和正式商户环境不使用这些合成支付脚本。

```sh
export POSTGRES_DB=skill_platform_load POSTGRES_PORT=55435 REDIS_PORT=56385
export DATABASE_URL=postgresql://skill_platform:skill_platform_dev@127.0.0.1:55435/skill_platform_load
export REDIS_URL=redis://127.0.0.1:56385/0 NODE_ENV=development HOST=127.0.0.1 PORT=3405
export BASE_URL=http://127.0.0.1:3405
export MOCK_PAYMENT_WEBHOOK_SECRET="$(openssl rand -hex 32)"
docker compose -p skill-m105-load up -d --wait postgres redis
pnpm db:migrate
pnpm db:seed
pnpm --filter @skill-platform/api build
node apps/api/dist/main.js &
api_pid=$!
export FIXTURES_FILE="$(mktemp -d)/fixtures.json"
node loadtest/local-fixtures.mjs "$FIXTURES_FILE"
export RUN_ID="local-$(date +%s)" ALLOW_FIXTURE_MODE=mock
for load_case in read order callback demand; do
  VUS=5 SCENARIO="$load_case" k6 run loadtest/k6.js
done
VUS=500 SCENARIO=read k6 run loadtest/k6.js
node apps/api/dist/reconcile-ledger.js
kill "$api_pid"
docker compose -p skill-m105-load stop
```

本地先准备项目既有的 `.env`，并使用开发供应商配置。启动 API 后等待 `/health/ready` 返回成功，再生成数据。脚本把短期测试令牌与 Mock 签名材料写到权限为 0600 的临时文件。运行结束后删除临时文件。两个对账计数非零时命令退出失败。

`VUS` 默认为 500，`ITERATIONS` 默认为每个 VU 一轮。可用 `CALLBACKS` 指定同一笔交易的重复通知数。读操作检查首页、附近技能和单技能详情。支付检查创建订单、原样签名通知和重复投递。选人测试只接受一个 200 与一个 409。

正式预发负载测试显式设置两个相同的 HTTPS 地址 `BASE_URL` 和 `STAGING_BASE_URL`，并从多个经授权的测试来源以符合实际的用户分布发起请求。预发保持真实限流、鉴权、幂等和事务。真实供应商模式的写入与回调需用供应商认可的沙箱；合成签名的测试使用另建的 Mock 环境。
