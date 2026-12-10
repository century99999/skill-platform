import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Popconfirm,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { AdminApi, AdminPage, AdminRow, Operator } from './api';

const statusNames: Record<string, string> = {
  active: '正常',
  banned: '已封禁',
  deleting: '注销中',
  deleted: '已注销',
  pending: '待处理',
  valid: '成立',
  invalid: '不成立',
  open: '待仲裁',
  resolved_refund: '全额退款',
  resolved_release: '放款',
  resolved_partial: '部分退款',
  pending_payment: '待支付',
  paid: '待接单',
  accepted: '已接单',
  in_service: '服务中',
  pending_confirm: '待确认',
  completed: '已完成',
  cancelled: '已关闭',
  disputed: '纠纷中',
  refunding: '退款中',
  refunded: '已退款',
  reviewing: '待审核',
  approved: '已通过',
  rejected: '已驳回',
  paying: '打款中',
  succeeded: '成功',
  failed: '失败',
  verified: '已核验',
  revoked: '已撤销',
};

const moderationTypes: Record<string, string> = {
  skill: '技能',
  certification: '资质',
  avatar: '头像',
  nickname: '昵称',
  bio: '简介',
  video: '视频',
  comment: '评论',
  demand: '需求',
};

type Action = {
  title: string;
  message?: string;
  options?: { label: string; value: string }[];
  amountMax?: number;
  needsReason?: boolean;
  save: (values: Entry) => Promise<unknown>;
};
type Entry = { option?: string; amount?: number; reason?: string };
type Fields = [string, string][];

const specs: Record<string, { fields: Fields; statuses?: string[]; search?: string }> = {
  moderation: {
    fields: [
      ['id', '审核编号'],
      ['biz_type', '类型'],
      ['biz_id', '对象编号'],
      ['content_ref', '提交内容'],
      ['created_at', '提交时间'],
    ],
  },
  users: {
    fields: [
      ['id', '用户编号'],
      ['nickname', '昵称'],
      ['city_code', '城市代码'],
      ['is_expert', '达人'],
      ['status', '状态'],
      ['created_at', '注册时间'],
    ],
    statuses: ['active', 'banned', 'deleting', 'deleted'],
    search: '搜索昵称或用户编号',
  },
  orders: {
    fields: [
      ['order_no', '订单号'],
      ['source', '来源'],
      ['status', '状态'],
      ['total_amount', '实付 / 分'],
      ['expert_income', '达人所得 / 分'],
      ['platform_fee', '抽成 / 分'],
      ['created_at', '创建时间'],
    ],
    statuses: [
      'pending_payment',
      'paid',
      'accepted',
      'in_service',
      'pending_confirm',
      'completed',
      'cancelled',
      'disputed',
      'refunded',
    ],
    search: '输入完整订单号',
  },
  disputes: {
    fields: [
      ['order_no', '订单号'],
      ['reason', '纠纷原因'],
      ['evidence', '证据'],
      ['total_amount', '实付 / 分'],
      ['status', '状态'],
      ['resolution', '结果说明'],
      ['created_at', '提交时间'],
    ],
    statuses: ['open', 'resolved_refund', 'resolved_release', 'resolved_partial'],
  },
  reports: {
    fields: [
      ['id', '举报编号'],
      ['target_type', '对象类型'],
      ['target_id', '对象编号'],
      ['reason', '举报原因'],
      ['content', '说明'],
      ['images', '凭证'],
      ['status', '状态'],
      ['handle_result', '处理结果'],
    ],
    statuses: ['pending', 'valid', 'invalid'],
  },
  'finance/withdrawals': {
    fields: [
      ['withdraw_no', '提现单号'],
      ['user_id', '用户编号'],
      ['amount', '申请 / 分'],
      ['service_charge', '手续费 / 分'],
      ['actual_amount', '到账 / 分'],
      ['status', '状态'],
      ['reject_reason', '处理说明'],
      ['created_at', '申请时间'],
    ],
    statuses: ['reviewing', 'approved', 'rejected', 'paying', 'succeeded', 'failed'],
  },
  'finance/iap': {
    fields: [
      ['transaction_id', 'Apple 交易号'],
      ['product_id', '商品'],
      ['user_id', '用户编号'],
      ['status', '状态'],
      ['credited_coins', '原入账币'],
      ['net_coins', '净入账币'],
      ['consistent', '对账一致'],
      ['purchased_at', '购买时间'],
    ],
    statuses: ['verified', 'refunded', 'revoked'],
  },
  'audit-logs': {
    fields: [
      ['admin_id', '管理员编号'],
      ['action', '操作'],
      ['resource', '资源'],
      ['target_id', '对象编号'],
      ['request_id', '请求编号'],
      ['created_at', '操作时间'],
    ],
  },
};

const catalogs: Record<string, { key: string; fields: Fields }> = {
  categories: {
    key: 'id',
    fields: [
      ['name', '类别名称'],
      ['parent_id', '上级分类'],
      ['sort', '排序'],
      ['allow_onsite', '可上门'],
      ['need_qualification', '需资质'],
      ['is_enabled', '启用'],
      ['icon_url', '图标地址'],
    ],
  },
  banners: {
    key: 'id',
    fields: [
      ['position', '投放位置'],
      ['image_url', '图片地址'],
      ['jump_url', '跳转地址'],
      ['city_code', '城市代码'],
      ['start_at', '开始时间'],
      ['end_at', '结束时间'],
      ['sort', '排序'],
    ],
  },
  coupons: {
    key: 'id',
    fields: [
      ['name', '名称'],
      ['coupon_type', '类型'],
      ['value', '金额 / 分或折扣 / 万分比'],
      ['min_amount', '门槛 / 分'],
      ['category_id', '分类编号'],
      ['valid_days', '有效天数'],
      ['total_quota', '总额度'],
      ['is_enabled', '启用'],
    ],
  },
  levels: {
    key: 'level',
    fields: [
      ['level', '等级'],
      ['name', '名称'],
      ['min_score', '最低分数'],
      ['recommend_weight', '推荐权重'],
    ],
  },
  privileges: {
    key: 'id',
    fields: [
      ['name', '名称'],
      ['min_level', '最低等级'],
      ['privilege_key', '特权键'],
      ['content', '权益说明'],
      ['icon_url', '图标地址'],
    ],
  },
  tasks: {
    key: 'id',
    fields: [
      ['task_key', '任务键'],
      ['name', '名称'],
      ['score', '分数'],
      ['repeatable', '可重复'],
      ['jump_url', '跳转地址'],
    ],
  },
  configs: {
    key: 'key',
    fields: [
      ['key', '配置键'],
      ['value', '配置值'],
      ['description', '说明'],
      ['updated_at', '修改时间'],
    ],
  },
};

function label(value: unknown, field: string) {
  if (field === 'status') {
    const status = String(value ?? '');
    const color = ['failed', 'banned', 'rejected', 'refunded'].includes(status)
      ? 'red'
      : ['reviewing', 'open', 'pending', 'disputed'].includes(status)
        ? 'gold'
        : ['active', 'approved', 'verified', 'completed', 'succeeded'].includes(status)
          ? 'green'
          : undefined;
    return <Tag color={color}>{statusNames[status] ?? status}</Tag>;
  }
  if (field === 'biz_type') return moderationTypes[String(value)] ?? String(value);
  if (field === 'consistent')
    return <Tag color={value ? 'green' : 'red'}>{value ? '一致' : '有差异'}</Tag>;
  if (field.endsWith('_at') || field === 'last_seen')
    return value ? new Date(String(value)).toLocaleString('zh-CN') : '—';
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function columns(fields: Fields): ColumnsType<AdminRow> {
  return fields.map(([key, title]) => ({
    key,
    title,
    dataIndex: key,
    ellipsis: true,
    width: ['content_ref', 'reason', 'handle_result', 'evidence', 'images', 'value'].includes(key)
      ? 208
      : 140,
    render: (value: unknown) => label(value, key),
  }));
}

const text = (error: unknown) => (error instanceof Error ? error.message : '请求失败');

function ReadableDetails({ row }: { row: AdminRow }) {
  return (
    <dl>
      {Object.entries(row)
        .filter(([, value]) => value != null)
        .map(([field, value]) => (
          <div key={field}>
            <dt>{field}</dt>
            <dd>{label(value, field)}</dd>
          </div>
        ))}
    </dl>
  );
}

function ActionDialog({
  action,
  close,
  finished,
}: {
  action: Action;
  close: () => void;
  finished: () => void;
}) {
  const [form] = Form.useForm<Entry>();
  const choice = Form.useWatch('option', form);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(values: Entry) {
    setError('');
    setBusy(true);
    try {
      await action.save(values);
      finished();
    } catch (error) {
      setError(text(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={action.title}
      onCancel={close}
      onOk={() => form.submit()}
      confirmLoading={busy}
      closable={!busy}
    >
      {error && <Alert type="error" showIcon message={error} />}
      {action.message && <p>{action.message}</p>}
      <Form form={form} layout="vertical" onFinish={submit}>
        {action.options && (
          <Form.Item name="option" label="处理结果" rules={[{ required: true }]}>
            <Select options={action.options} />
          </Form.Item>
        )}
        {choice === 'partial' && (
          <Form.Item
            name="amount"
            label="退款金额（分）"
            rules={[{ required: true, type: 'integer', min: 1, max: action.amountMax }]}
          >
            <InputNumber min={1} max={action.amountMax} precision={0} />
          </Form.Item>
        )}
        {(action.needsReason || ['block', 'rejected', 'failed'].includes(choice ?? '')) && (
          <Form.Item name="reason" label="处理说明" rules={[{ required: true, whitespace: true }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

function CatalogDialog({
  config,
  row,
  api,
  kind,
  close,
  finished,
}: {
  config: (typeof catalogs)[string];
  row?: AdminRow;
  api: AdminApi;
  kind: string;
  close: () => void;
  finished: () => void;
}) {
  const values = row
    ? Object.fromEntries(
        Object.entries(row)
          .filter(([key]) => !['id', 'updated_at', config.key].includes(key))
          .map(([key, value]) => {
            if (['value', 'min_amount', 'recommend_weight'].includes(key) && kind !== 'configs')
              return [key, Number(value)];
            return [key, value];
          }),
      )
    : {};
  const [source, setSource] = useState(JSON.stringify(values, null, 2));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const values = JSON.parse(source);
      const path = row
        ? `catalog/${kind}/${encodeURIComponent(String(row[config.key]))}`
        : `catalog/${kind}`;
      await api(path, { values }, row ? 'PUT' : 'POST');
      finished();
    } catch (error) {
      setError(error instanceof SyntaxError ? '请输入有效的 JSON 对象' : text(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={row ? '编辑配置' : '新增配置'}
      onOk={() => void submit()}
      confirmLoading={busy}
      onCancel={close}
    >
      {error && <Alert message={error} type="error" showIcon />}
      <Form layout="vertical">
        <Form.Item
          label="配置 JSON"
          extra={config.fields
            .filter(([key]) => key !== 'updated_at')
            .map(([key, title]) => `${key}（${title}）`)
            .join('、')}
        >
          <Input.TextArea
            value={source}
            onChange={(event) => setSource(event.target.value)}
            rows={12}
            spellCheck={false}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function SimpleTable({
  route,
  api,
  operator,
}: {
  route: string;
  api: AdminApi;
  operator: Operator;
}) {
  const kind = route.startsWith('catalog/') ? route.split('/')[1] : '';
  const spec = specs[route];
  const config = catalogs[kind];
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [editing, setEditing] = useState<{ row?: AdminRow } | null>(null);
  const [details, setDetails] = useState<AdminRow | null>(null);

  const load = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      const query = new URLSearchParams();
      if (status) query.set('status', status);
      if (search) query.set('q', search);
      if (cursor) query.set('cursor', cursor);
      setBusy(true);
      setError('');
      try {
        const page = await api<AdminPage>(`${route}?${query}`);
        if (!signal?.aborted) {
          setRows((rows) => (cursor ? [...rows, ...page.items] : page.items));
          setNext(page.next_cursor);
        }
      } catch (error) {
        if (!signal?.aborted) setError(text(error));
      } finally {
        if (!signal?.aborted) setBusy(false);
      }
    },
    [api, route, search, status],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    return () => controller.abort();
  }, [load]);

  const canArbitrate = operator.role === 'finance' || operator.role === 'super_admin';
  const choices = (values: string[]) =>
    values.map((value) => ({ value, label: statusNames[value] ?? value }));
  function rowAction(row: AdminRow) {
    const id = String(row.id);
    if (config)
      return (
        <Button type="link" onClick={() => setEditing({ row })}>
          编辑
        </Button>
      );
    if (route === 'moderation')
      return (
        <Button
          type="link"
          onClick={() =>
            setAction({
              title: '内容审核',
              options: [
                { value: 'pass', label: '通过' },
                { value: 'block', label: '拒绝' },
              ],
              save: ({ option, reason }) =>
                api(`moderation/${id}/resolve`, { decision: option, reason }),
            })
          }
        >
          审核
        </Button>
      );
    if (route === 'users')
      return (
        <>
          <Button
            type="link"
            onClick={() => {
              api<AdminRow>(`users/${id}/identity`)
                .then((identity) => {
                  modal.info({
                    title: '实名信息',
                    content:
                      identity.status === 'passed' ? (
                        <p>
                          {String(identity.real_name)} · {String(identity.id_card)}
                        </p>
                      ) : (
                        '未通过实名认证'
                      ),
                  });
                })
                .catch((error) => void message.error(text(error)));
            }}
          >
            查看实名
          </Button>
          {['active', 'banned'].includes(String(row.status)) && (
            <Button
              type="link"
              danger={row.status === 'active'}
              onClick={() => {
                const banned = row.status === 'active';
                setAction({
                  title: banned ? '封禁用户' : '解除封禁',
                  message: banned
                    ? `封禁 ${row.nickname} 并撤销其登录会话？`
                    : `恢复 ${row.nickname} 的登录权限？`,
                  save: () => api(`users/${id}/ban`, { banned }),
                });
              }}
            >
              {row.status === 'active' ? '封禁' : '解封'}
            </Button>
          )}
        </>
      );
    if (route === 'disputes' && row.status === 'open' && canArbitrate)
      return (
        <Button
          type="link"
          onClick={() =>
            setAction({
              title: '纠纷仲裁',
              needsReason: true,
              amountMax: Number(row.total_amount) - 1,
              options: [
                { label: '全额退款', value: 'refund' },
                { label: '放款', value: 'release' },
                ...(Number(row.total_amount) > 1 ? [{ label: '部分退款', value: 'partial' }] : []),
              ],
              save: ({ option, amount, reason }) =>
                api(`disputes/${id}/arbitrate`, {
                  outcome: option,
                  reason,
                  ...(option === 'partial' ? { refund_amount: amount } : {}),
                }),
            })
          }
        >
          仲裁
        </Button>
      );
    if (route === 'finance/withdrawals') {
      const transitions: Record<string, string[]> = {
        reviewing: ['approved', 'rejected'],
        approved: ['paying'],
        paying: ['succeeded', 'failed'],
      };
      const allowed = transitions[String(row.status)];
      if (allowed)
        return (
          <Button
            type="link"
            onClick={() =>
              setAction({
                title: '处理提现',
                options: choices(allowed),
                save: ({ option, reason }) =>
                  api(`finance/withdrawals/${id}/review`, { status: option, reason }),
              })
            }
          >
            处理
          </Button>
        );
    }
    if (route === 'reports' && row.status === 'pending')
      return (
        <Button
          type="link"
          onClick={() =>
            setAction({
              title: '处理举报',
              needsReason: true,
              options: choices(['valid', 'invalid']),
              save: ({ option, reason }) =>
                api(`reports/${id}/resolve`, { status: option, reason }),
            })
          }
        >
          处理
        </Button>
      );
  }

  function saved() {
    setAction(null);
    setEditing(null);
    void message.success('已保存');
    void load();
  }

  const fields = config ? config.fields : spec.fields;
  const canSeeDetails = ['moderation', 'orders', 'disputes', 'reports'].includes(route);
  return (
    <Card>
      <div className="toolbar">
        {spec?.search && (
          <Input.Search
            aria-label={spec.search}
            placeholder={spec.search}
            allowClear
            onSearch={setSearch}
            style={{ width: 235 }}
          />
        )}
        {spec?.statuses && (
          <Select
            aria-label="筛选状态"
            placeholder="全部状态"
            allowClear
            options={choices(spec.statuses)}
            onChange={(value) => setStatus(value ?? '')}
            style={{ width: 145 }}
          />
        )}
        <Button onClick={() => void load()} disabled={busy}>
          刷新
        </Button>
        {config && (
          <Button type="primary" onClick={() => setEditing({})}>
            新增配置
          </Button>
        )}
      </div>
      {error && <Alert type="error" message={error} showIcon />}
      <Table
        loading={busy}
        columns={[
          ...columns(fields),
          {
            title: '操作',
            key: 'operations',
            width: route === 'users' ? 176 : 145,
            fixed: 'right',
            render: (_, row) => (
              <div className="actions">
                {canSeeDetails && (
                  <Button type="link" onClick={() => setDetails(row)}>
                    查看
                  </Button>
                )}
                {rowAction(row)}
              </div>
            ),
          },
        ]}
        rowKey={(row) => String(row[config?.key ?? 'id'])}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        pagination={false}
        size="middle"
      />
      {next && (
        <div className="page-footer">
          <Button onClick={() => void load(next)} loading={busy}>
            加载更多
          </Button>
        </div>
      )}
      {action && <ActionDialog action={action} close={() => setAction(null)} finished={saved} />}
      {editing && (
        <CatalogDialog
          config={config}
          row={editing.row}
          kind={kind}
          api={api}
          close={() => setEditing(null)}
          finished={saved}
        />
      )}
      <Modal open={!!details} title="详情" footer={null} onCancel={() => setDetails(null)}>
        {details && <ReadableDetails row={details} />}
      </Modal>
    </Card>
  );
}

function Overview({ route, api }: { route: string; api: AdminApi }) {
  const risk = route === 'risk/accounts';
  const [data, setData] = useState<Record<string, AdminRow[]>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [orderId, setOrderId] = useState('');
  const { message } = App.useApp();
  const load = useCallback(
    async (order?: string) => {
      setBusy(true);
      setError('');
      try {
        setData(await api(order ? `${route}/${encodeURIComponent(order)}` : route));
      } catch (error) {
        setError(text(error));
      } finally {
        setBusy(false);
      }
    },
    [api, route],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function exportLedger(kind: string) {
    try {
      const result = await api<{ csv: string; truncated: boolean }>(
        `finance/ledger/${kind}/export`,
        {},
      );
      const url = URL.createObjectURL(
        new Blob(['\uFEFF', result.csv], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${kind}-ledger.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      if (result.truncated) void message.warning('已导出最新 5000 笔流水');
    } catch (error) {
      void message.error(text(error));
    }
  }
  const orderFields: Fields = [
    ['order_id', '订单编号'],
    ['order_no', '订单号'],
    ['status', '订单状态'],
    ['paid', '实付 / 分'],
    ['expert', '达人所得 / 分'],
    ['platform', '平台抽成 / 分'],
    ['refunded', '退款 / 分'],
    ['held', '待结算 / 分'],
    ['consistent', '对账一致'],
  ];
  const sections: [string, string, Fields][] = risk
    ? [
        [
          'shared_devices',
          '同设备多账号',
          [
            ['account_count', '账号数'],
            ['last_seen', '最近时间'],
          ],
        ],
        [
          'frequent_cancellations',
          '频繁取消',
          [
            ['user_id', '用户编号'],
            ['order_count', '订单数'],
          ],
        ],
        [
          'repeated_pairs',
          '频繁重复交易',
          [
            ['buyer_id', '买家编号'],
            ['expert_id', '达人编号'],
            ['order_count', '订单数'],
          ],
        ],
      ]
    : [
        ['orders', '订单分账', orderFields],
        ['discrepancies', '订单及钱包差异', [['user_id', '钱包用户编号'], ...orderFields]],
        [
          'channel_runs',
          '渠道对账记录',
          [
            ['report_day', '账单日'],
            ['channel', '渠道'],
            ['status', '状态'],
            ['report_rows', '记录数'],
            ['differences', '差异数'],
            ['checked_at', '对账时间'],
          ],
        ],
        [
          'channel_differences',
          '渠道账单差异',
          [
            ['report_day', '账单日'],
            ['channel', '渠道'],
            ['kind', '类型'],
            ['reference', '业务编号'],
            ['reason', '差异原因'],
            ['local_value', '平台记录'],
            ['provider_value', '渠道记录'],
          ],
        ],
        [
          'manual_operations',
          '待人工处理的渠道操作',
          [
            ['operation_no', '操作编号'],
            ['kind', '类型'],
            ['order_id', '订单编号'],
            ['attempts', '尝试次数'],
          ],
        ],
      ];
  return (
    <>
      <div className="toolbar">
        {!risk && (
          <Input.Search
            aria-label="订单编号"
            placeholder="输入订单编号核对"
            allowClear
            onSearch={(value) => {
              setOrderId(value);
              void load(value);
            }}
            style={{ width: 240 }}
          />
        )}
        <Button onClick={() => void load(orderId)} loading={busy}>
          刷新
        </Button>
        {!risk && (
          <Space wrap>
            <Button onClick={() => void exportLedger('platform')}>导出平台收入流水</Button>
            <Button onClick={() => void exportLedger('wallet')}>导出钱包流水</Button>
          </Space>
        )}
      </div>
      {error && <Alert type="error" message={error} showIcon />}
      {sections.map(([key, title, fields]) => (
        <Card className="section" key={key} title={title}>
          <Table
            columns={[
              ...columns(fields),
              ...(key === 'manual_operations'
                ? [
                    {
                      key: 'retry',
                      title: '操作',
                      render: (_: unknown, row: AdminRow) => (
                        <Popconfirm
                          title="用原操作编号重试？"
                          onConfirm={async () => {
                            try {
                              await api(
                                `finance/operations/${encodeURIComponent(String(row.operation_no))}/retry`,
                                {},
                              );
                              await load(orderId);
                            } catch (error) {
                              void message.error(text(error));
                            }
                          }}
                        >
                          <Button size="small">重试</Button>
                        </Popconfirm>
                      ),
                    },
                  ]
                : []),
            ]}
            loading={busy}
            dataSource={(data[key] ?? []).map((row, index) => ({ ...row, rowIndex: index }))}
            rowKey={(row) => String(row.rowIndex)}
            scroll={{ x: 'max-content' }}
            pagination={false}
            size="middle"
          />
        </Card>
      ))}
    </>
  );
}

export function AdminScreen(props: { route: string; api: AdminApi; operator: Operator }) {
  return ['risk/accounts', 'finance/reconciliation'].includes(props.route) ? (
    <Overview route={props.route} api={props.api} />
  ) : (
    <SimpleTable {...props} />
  );
}
