import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Alert,
  App as AntApp,
  Button,
  ConfigProvider,
  Form,
  Input,
  Layout,
  Menu,
  Spin,
  Tag,
} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import { RequestError, send, type AdminApi, type Operator, type Role } from './api';
import { AdminScreen } from './screens';
import './styles.css';

const roles: Record<Role, string> = {
  super_admin: '超级管理员',
  reviewer: '审核员',
  finance: '财务',
  support: '客服',
};
const modules: { title: string; items: { key: string; label: string; roles?: Role[] }[] }[] = [
  {
    title: '业务处理',
    items: [
      { key: 'moderation', label: '审核中心', roles: ['reviewer'] },
      { key: 'users', label: '用户管理', roles: ['support'] },
      { key: 'orders', label: '订单查询', roles: ['support', 'finance'] },
      { key: 'disputes', label: '纠纷仲裁', roles: ['support', 'finance'] },
      { key: 'reports', label: '举报处理', roles: ['support'] },
      { key: 'risk/accounts', label: '风险线索', roles: ['support'] },
    ],
  },
  {
    title: '资金管理',
    items: [
      { key: 'finance/withdrawals', label: '提现审核', roles: ['finance'] },
      { key: 'finance/reconciliation', label: '资金对账', roles: ['finance'] },
      { key: 'finance/iap', label: '内购对账', roles: ['finance'] },
    ],
  },
  {
    title: '运营与审计',
    items: [
      { key: 'catalog/categories', label: '技能分类' },
      { key: 'catalog/banners', label: '横幅' },
      { key: 'catalog/coupons', label: '优惠券模板' },
      { key: 'catalog/levels', label: '等级' },
      { key: 'catalog/privileges', label: '等级特权' },
      { key: 'catalog/tasks', label: '等级任务' },
      { key: 'catalog/configs', label: '应用配置' },
      { key: 'audit-logs', label: '操作日志' },
    ],
  },
];

const tokenKey = 'skill-platform-admin';
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '请求失败');

function Login({ signedIn }: { signedIn: (token: string, operator: Operator) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(values: { username: string; password: string; totp_code?: string }) {
    setError('');
    setBusy(true);
    try {
      const result = await send<{ access_token: string; admin: Operator }>('auth/login', '', {
        ...values,
        totp_code: values.totp_code || undefined,
      });
      signedIn(result.access_token, result.admin);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <section className="login-panel">
        <div className="brand-mark">技</div>
        <h1>登录管理后台</h1>
        {error && <Alert type="error" message={error} showIcon />}
        <Form layout="vertical" onFinish={submit} requiredMark={false}>
          <Form.Item name="username" label="管理员账号" rules={[{ required: true }]}>
            <Input autoComplete="username" autoFocus />
          </Form.Item>
          <Form.Item name="password" label="密码" rules={[{ required: true }]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="totp_code"
            label="动态验证码"
            rules={[{ pattern: /^\d{6}$/, message: '请输入 6 位动态验证码' }]}
          >
            <Input autoComplete="one-time-code" inputMode="numeric" maxLength={6} />
          </Form.Item>
          <Button block type="primary" htmlType="submit" loading={busy}>
            登录
          </Button>
        </Form>
      </section>
    </main>
  );
}

function Console() {
  const [token, setToken] = useState(() => sessionStorage.getItem(tokenKey) ?? '');
  const [operator, setOperator] = useState<Operator | null>(null);
  const [route, setRoute] = useState('');
  const [startupError, setStartupError] = useState('');
  const { message } = AntApp.useApp();
  const clearSession = useCallback(() => {
    sessionStorage.removeItem(tokenKey);
    setToken('');
    setOperator(null);
    setRoute('');
  }, []);
  useEffect(() => {
    if (!token || operator) return;
    let active = true;
    send<Operator>('auth/me', token)
      .then((info) => {
        if (active) setOperator(info);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setStartupError(errorMessage(error));
        clearSession();
      });
    return () => {
      active = false;
    };
  }, [token, operator, clearSession]);

  const api: AdminApi = useCallback(
    async <T,>(path: string, body?: unknown, method?: string) => {
      try {
        return await send<T>(path, token, body, method);
      } catch (error) {
        if (error instanceof RequestError && error.status === 401) {
          setStartupError(error.message);
          clearSession();
        }
        throw error;
      }
    },
    [token, clearSession],
  );

  if (token && !operator)
    return (
      <div className="loading">
        <Spin size="large" />
      </div>
    );
  if (!operator)
    return (
      <>
        {startupError && (
          <div className="session-alert">
            <Alert type="warning" message={startupError} showIcon />
          </div>
        )}
        <Login
          signedIn={(next, info) => {
            sessionStorage.setItem(tokenKey, next);
            setStartupError('');
            setToken(next);
            setOperator(info);
          }}
        />
      </>
    );

  const groups = modules
    .map(({ title, items }) => ({
      label: title,
      type: 'group' as const,
      children: items.filter(
        (item) => operator.role === 'super_admin' || item.roles?.includes(operator.role),
      ),
    }))
    .filter((group) => group.children.length > 0);
  const all = groups.flatMap((group) => group.children);
  const current = all.find((item) => item.key === route) ?? all[0];

  return (
    <Layout className="console">
      <Layout.Sider width={218} breakpoint="md" collapsedWidth={0} theme="dark" className="sidebar">
        <div className="brand">
          <span className="brand-mark">技</span>
          <span>
            技能平台<small>管理后台</small>
          </span>
        </div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[current.key]}
          items={groups}
          onClick={(event) => setRoute(event.key)}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="topbar">
          <span>运营工作台</span>
          <div>
            <Tag>{roles[operator.role]}</Tag>
            <strong>{operator.username}</strong>
            <Button
              type="text"
              onClick={() => {
                api('auth/logout', {})
                  .then(clearSession)
                  .catch((error) => void message.error(errorMessage(error)));
              }}
            >
              退出
            </Button>
          </div>
        </Layout.Header>
        <Layout.Content className="workspace">
          <h1>{current.label}</h1>
          <AdminScreen key={current.key} route={current.key} api={api} operator={operator} />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#166e62',
          borderRadius: 8,
          fontFamily: 'Inter, system-ui, sans-serif',
        },
        components: {
          Layout: { siderBg: '#14262e', bodyBg: '#f3f6f4' },
          Menu: {
            darkItemBg: '#14262e',
            darkItemSelectedBg: '#245e56',
            darkItemHoverBg: '#1e4141',
          },
        },
      }}
    >
      <AntApp>
        <Console />
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);
