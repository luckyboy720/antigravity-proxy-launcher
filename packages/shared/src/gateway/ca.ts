/**
 * MITM CA 证书的安装与卸载。
 *
 * 背景：MITM 网关用自己的 CA 给上游域名签发证书（goproxy 的行为）。
 * 如果不信任这个 CA，被网关截获的 HTTPS 请求会直接报证书错误。
 *
 * 两端的信任机制完全不同，必须分开处理。以下结论都是**本机实测**得到的
 * （Go 1.27.4 / Electron / Windows 11），不是推测：
 *
 * **Windows**
 *   - 首选 `certutil -user -addstore Root`：装进**当前用户**的 Root 库，
 *     不需要管理员权限，也不会影响机器上其他用户。
 *   - 实测：**Go 与 Chromium 都认用户 Root 库**。
 *     - Go：crypto/x509 在 Windows 上走平台验证器（CertGetCertificateChain），
 *       它会查 CurrentUser\Root 库 → 装完即生效。
 *     - Chromium：Electron 的网络栈同样查 OS 根证书库 → 装完即生效。
 *   - 所以 Windows 上**不需要** NODE_EXTRA_CA_CERTS（它只影响 Node 的 TLS
 *     栈，Electron 主进程走的是 Chromium 网络栈）。
 *   - `SSL_CERT_FILE` 在 Windows 上其实也能用（Go 1.27 起
 *     `x509sslcertoverrideplatform` 默认开启），但它是**替换**语义 ——
 *     必须自备「系统根 + MITM CA」合并包，收益为零而复杂度高，不采用。
 *
 * **Linux**
 *   - Chromium 用 NSS 数据库（~/.pki/nssdb），**不认**系统根证书库，
 *     所以要 `certutil -A -d sql:$HOME/.pki/nssdb`（NSS 的 certutil，
 *     与 Windows 的不是同一个程序，来自 libnss3-tools / nss-tools 包）。
 *   - Go 认 `SSL_CERT_FILE`，但语义是**替换**：直接指向 MITM CA 会让所有
 *     公共 CA 都失效。所以要生成「系统根证书 + MITM CA」的合并包，
 *     再把它注入给子进程（见 resolveChildCaEnv）。
 *     照搬上游 `CABundleService` 的守卫：合并包里的证书数 < 100 就不写，
 *     避免因为系统根证书路径不对而产出一个只含 MITM CA 的残包 ——
 *     那会让所有 HTTPS 直接失败，比不装还糟。
 *   - 也可以装进系统证书库（/usr/local/share/ca-certificates/ +
 *     update-ca-certificates），但那需要 sudo，GUI 启动器里不可靠，
 *     所以只作为可选的补充手段，不作为主路径。
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import tls from 'node:tls';

import { runCommand } from '../util/exec.ts';

/** Linux 上系统根证书包的常见位置，按优先级排列。 */
const LINUX_SYSTEM_CA_BUNDLES = [
  '/etc/ssl/certs/ca-certificates.crt',
  '/etc/pki/tls/certs/ca-bundle.crt',
  '/etc/ssl/ca-bundle.pem',
  '/etc/pki/tls/cacert.pem',
  '/etc/ssl/cert.pem',
];

/**
 * 合并包里的证书数下限。
 *
 * 正常系统根证书包有 100+ 张证书。如果读到的数量远低于这个数，说明找到的
 * 文件不对（或者是个空文件），这时宁可不要合并包 —— SSL_CERT_FILE 指向
 * 一个残缺的包等于把所有 HTTPS 都废掉，比不装 MITM CA 严重得多。
 */
const MIN_SYSTEM_CA_CERTS = 100;

/** Windows 上 goproxy CA 的证书名（certutil 删除时按名字匹配）。 */
const GoproXY_CA_SUBJECT = 'goproxy.github.io';

/**
 * certutil 的超时。
 *
 * 实测：证书**不在**库里时，首次装入用户 Root 库要 ~9.4s（已在库里只要 ~1.2s），
 * `delstore` 也可能接近 10s。默认 15s 超时在机器负载高（Electron 正跑着）时
 * 会被打断 —— 表现是「退出码 1」，但证书其实已经装进去了。
 */
const CERTUTIL_TIMEOUT_MS = 60_000;

/**
 * 运行 Windows 上的 certutil 并正确解码输出。
 *
 * certutil 按系统 ANSI 代码页输出（简体中文环境是 GBK），
 * 用 UTF-8 解码会得到「受信任的根证书颁发机构」变成乱码。
 */
function runCertutil(args: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      'certutil',
      args,
      {
        encoding: 'buffer',
        timeout: CERTUTIL_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const buf = Buffer.concat([
          Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
          Buffer.isBuffer(stderr) ? stderr : Buffer.alloc(0),
        ]);
        let text = '';
        try {
          text = new TextDecoder('gbk').decode(buf);
        } catch {
          text = buf.toString('utf8');
        }
        const raw = (err as { code?: unknown } | null)?.code;
        const code = typeof raw === 'number' ? raw : err ? 1 : 0;
        resolve({ code, output: text.trim() });
      },
    );
  });
}

/** NSS 数据库里给 MITM CA 起的名字。 */
export const NSS_CA_NICKNAME = 'Antigravity Proxy Launcher MITM CA';

export interface CaInstallResult {
  ok: boolean;
  /** 面向用户的中文说明。 */
  message: string;
  /** 实际执行的动作，用于在 UI 里展示。 */
  actions: string[];
}

/** 统计 PEM 文件里的 CERTIFICATE 块数量。 */
export function countPemCertificates(pem: string): number {
  const matches = pem.match(/-----BEGIN CERTIFICATE-----/g);
  return matches ? matches.length : 0;
}

/** 找到 Linux 上的系统根证书包；找不到返回 null。 */
export function findLinuxSystemCaBundle(): string | null {
  for (const p of LINUX_SYSTEM_CA_BUNDLES) {
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * 生成「系统根证书 + MITM CA」的合并包。
 *
 * 系统根证书优先用 Linux 的系统包；没有或数量不足时回退到 Node 内置的
 * Mozilla 根证书集（121 张，覆盖主流 CA）。
 *
 * 返回合并包路径；无法构造时返回 null，表示**不要**设置 SSL_CERT_FILE。
 */
export function buildCombinedCaBundle(caPemPath: string, outPath: string): string | null {
  if (!existsSync(caPemPath)) return null;

  let caPem: string;
  try {
    caPem = readFileSync(caPemPath, 'utf8');
  } catch {
    return null;
  }
  if (countPemCertificates(caPem) < 1) return null;

  let basePem: string | null = null;
  const systemBundle = findLinuxSystemCaBundle();
  if (systemBundle) {
    try {
      const sys = readFileSync(systemBundle, 'utf8');
      if (countPemCertificates(sys) >= MIN_SYSTEM_CA_CERTS) basePem = sys;
    } catch {
      basePem = null;
    }
  }
  if (!basePem) {
    const moz = tls.rootCertificates.join('\n');
    if (countPemCertificates(moz) < MIN_SYSTEM_CA_CERTS) return null;
    basePem = moz;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${basePem.trimEnd()}\n\n${caPem.trimEnd()}\n`, 'utf8');
  return outPath;
}

/**
 * 计算要注入给子进程的环境变量。
 *
 * Go 认 `SSL_CERT_FILE`，而它是**替换**语义 —— 只写 MITM CA 会让程序
 * 不再信任任何公共 CA（Google、Microsoft 全部握手失败）。所以必须给
 * 「系统根 + MITM CA」的合并包。
 *
 * Linux 上这是唯一可行的办法（Chromium 用 NSS 数据库，得另行安装）。
 *
 * Windows 上原本靠「把 CA 装进用户 Root 库」解决 Go 的信任问题，
 * 但实测这条路在无人值守时**必然失败**：
 *
 *   - `certutil -user -f -addstore Root` 会弹出「安全警告」确认框，
 *     没人点就无限等待（实测卡死 185 秒），被超时杀掉后报「退出码 1」；
 *   - `Import-Certificate` 与 `X509Store.Add` 同样弹框，
 *     后者直接报「此操作中不允许使用 UI」。
 *
 * 而 OAuth 登录走的是**系统浏览器**，浏览器用 Windows 证书库，
 * 不受 MITM CA 影响 —— 也就是说 CA 装不装都不影响登录。
 *
 * 所以 Windows 上也一律注入合并包：Go 语言服务器（Antigravity 的核心）
 * 由此信任 MITM CA，不再依赖系统证书库，也就不再有弹窗问题。
 * Electron 主进程仍需要系统证书库（Chromium 不认 SSL_CERT_FILE）。
 */
export function resolveChildCaEnv(
  caPemPath: string,
  combinedBundlePath: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  if (platform !== 'linux' && platform !== 'win32') return {};

  const bundle = buildCombinedCaBundle(caPemPath, combinedBundlePath);
  if (!bundle) return {};
  return { SSL_CERT_FILE: bundle };
}

/**
 * 把 MITM CA 装进当前用户的信任库。
 *
 * @param caPemPath 网关导出的 goproxy_ca.pem
 * @param platform 目标平台，仅用于测试注入
 */
export async function installMitmCa(
  caPemPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<CaInstallResult> {
  const actions: string[] = [];

  if (!existsSync(caPemPath)) {
    return {
      ok: false,
      message: `找不到 CA 证书文件：${caPemPath}。请先启动一次 MITM 网关（它启动时会导出 CA）。`,
      actions,
    };
  }

  if (platform === 'win32') {
    // 用户级 Root 库，免管理员。-f 强制覆盖（重复安装时幂等）。
    const res = await runCertutil(['-user', '-f', '-addstore', 'Root', caPemPath]);
    if (res.code === 0) {
      actions.push('certutil -user -addstore Root');
      return {
        ok: true,
        message:
          '已把 MITM CA 装入当前用户的受信任根证书库（免管理员）。Go 语言服务器与 Electron 都会信任它。',
        actions,
      };
    }
    return {
      ok: false,
      message: `certutil 失败（退出码 ${res.code}）：${res.output || '无输出'}`,
      actions,
    };
  }

  if (platform === 'linux') {
    // Chromium/Electron 走 NSS 数据库 —— 这是 Linux 上唯一能让 Chromium
    // 信任 MITM CA 的免 sudo 途径。
    const nssDb = join(homedir(), '.pki', 'nssdb');
    if (!existsSync(dirname(nssDb))) {
      try {
        mkdirSync(dirname(nssDb), { recursive: true });
      } catch {
        /* 下面的 certutil 会自己报错 */
      }
    }

    const nss = await runCommand('certutil', [
      '-A',
      '-n',
      NSS_CA_NICKNAME,
      '-t',
      'C,,',
      '-i',
      caPemPath,
      '-d',
      `sql:${nssDb}`,
    ]);
    if (nss.code === 0) {
      actions.push(`certutil -A -d sql:${nssDb}`);
    }

    // 系统根证书库：需要 sudo。装不了不算致命 —— Chromium 走 NSS 已经够了，
    // Go 侧用 SSL_CERT_FILE 合并包兜底。
    const sysInstall = await runCommand('sudo', [
      'install',
      '-m',
      '644',
      caPemPath,
      '/usr/local/share/ca-certificates/antigravity-proxy-launcher.crt',
    ]);
    if (sysInstall.code === 0) {
      const upd = await runCommand('sudo', ['update-ca-certificates']);
      if (upd.code === 0) {
        actions.push('sudo update-ca-certificates');
      }
    }

    if (actions.length === 0) {
      return {
        ok: false,
        message:
          '未能安装 MITM CA：NSS 库写入失败且系统证书库需要管理员权限。' +
          '请手动执行：sudo install -m 644 <ca.pem> /usr/local/share/ca-certificates/ && sudo update-ca-certificates',
        actions,
      };
    }

    return {
      ok: true,
      message: `已把 MITM CA 装入 ${actions.join('；')}。Go 语言服务器另有 SSL_CERT_FILE 合并包兜底。`,
      actions,
    };
  }

  return {
    ok: false,
    message: `暂不支持在 ${platform} 上安装 MITM CA。`,
    actions,
  };
}

/** 从信任库中移除 MITM CA。 */
export async function uninstallMitmCa(
  platform: NodeJS.Platform = process.platform,
): Promise<CaInstallResult> {
  const actions: string[] = [];

  if (platform === 'win32') {
    // Windows 侧按证书名删除：certutil 删除 Root 库条目要用 subject 名字。
    const res = await runCertutil(['-user', '-delstore', 'Root', GoproXY_CA_SUBJECT]);
    if (res.code === 0) {
      actions.push('certutil -user -delstore Root');
      return { ok: true, message: '已从当前用户的根证书库移除 goproxy CA。', actions };
    }
    return {
      ok: false,
      message: `certutil 删除失败（退出码 ${res.code}）：${res.output || '无输出'}`,
      actions,
    };
  }

  if (platform === 'linux') {
    const nssDb = join(homedir(), '.pki', 'nssdb');
    const nss = await runCommand('certutil', ['-D', '-n', NSS_CA_NICKNAME, '-d', `sql:${nssDb}`]);
    if (nss.code === 0) actions.push('certutil -D -d sql:nssdb');

    const rm = await runCommand('sudo', [
      'rm',
      '-f',
      '/usr/local/share/ca-certificates/antigravity-proxy-launcher.crt',
    ]);
    if (rm.code === 0) {
      const upd = await runCommand('sudo', ['update-ca-certificates']);
      if (upd.code === 0) actions.push('sudo update-ca-certificates');
    }

    return {
      ok: actions.length > 0,
      message:
        actions.length > 0
          ? '已移除 MITM CA。'
          : '未找到可移除的 MITM CA 条目（可能从未安装，或需要管理员权限清理系统证书库）。',
      actions,
    };
  }

  return { ok: false, message: `暂不支持在 ${platform} 上卸载 MITM CA。`, actions };
}

/** 检查 MITM CA 是否已在系统信任库中。 */
export async function checkMitmCaInstalled(
  platform: NodeJS.Platform = process.platform,
): Promise<{ installed: boolean; detail: string }> {
  if (platform === 'win32') {
    const res = await runCertutil(['-user', '-store', 'Root']);
    // 空库时 certutil 会返回非 0，但仍会打印库名 —— 所以按输出内容判断，
    // 不能拿退出码当「读取失败」。
    const found = res.output.includes(GoproXY_CA_SUBJECT);
    return {
      installed: found,
      detail: found ? '已在用户根证书库中找到 goproxy CA' : '用户根证书库中没有 goproxy CA',
    };
  }

  if (platform === 'linux') {
    const nssDb = join(homedir(), '.pki', 'nssdb');
    if (!existsSync(nssDb)) {
      return { installed: false, detail: 'NSS 数据库不存在（~/.pki/nssdb）' };
    }
    return new Promise((resolve) => {
      execFile(
        'certutil',
        ['-L', '-d', `sql:${nssDb}`],
        { encoding: 'utf8' },
        (err, stdout) => {
          if (err) {
            resolve({ installed: false, detail: `无法读取 NSS 数据库：${err.message}` });
            return;
          }
          const found = stdout.includes(NSS_CA_NICKNAME);
          resolve({
            installed: found,
            detail: found ? '已在 NSS 数据库中找到 MITM CA' : 'NSS 数据库中没有 MITM CA',
          });
        },
      );
    });
  }

  return { installed: false, detail: `暂不支持在 ${platform} 上检测` };
}
