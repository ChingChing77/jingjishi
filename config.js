/* ==========================================================================
 * 中级经济师备考系统（商业订阅版）· 前端配置
 * 部署到 Cloudflare Pages 前，把下方 SUPABASE_URL 与 SUPABASE_ANON_KEY
 * 替换为你在 Supabase Dashboard -> Project Settings -> API 中获取的值即可。
 * 注意：ANON KEY 是公开客户端密钥，权限由数据库 RLS 严格隔离；
 *       绝不要把 SERVICE_ROLE_KEY 填进前端文件！
 * ========================================================================== */
window.APP_CONFIG = {
  APP_NAME: '中级经济师备考系统 2026',
  SUPABASE_URL: 'https://oevwfzirhdnupcmrhwzq.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_Rtyuh54jOKBLlzYVB6goCw_pKh53Tt1',
  // 防共享账号：同一账号最多允许同时在线的设备数（服务端 RPC 强制执行）
  MAX_DEVICES: 2,
  // 兑换码购买引导文案（冷启动阶段填你的微信/小红书/小店链接，接入自动支付后可替换）
  PURCHASE_GUIDE: '联系客服或前往官方小店获取兑换码后，在下方输入即可秒速开通会员（自动累加有效期）。',
  PLANS: [
    { name: '单科考季卡（180天）', subject: '经济基础 或 人力资源 任选一科', price: '¥69', tag: '适合单科冲刺', perks: ['解锁所选科目全部章节讲义', '全库章节练习 + 真题模拟题', '历年真题全套 + 逐项解析', '无限次全真限时模考 + 云端同步'] },
    { name: '双科通关卡（365天）', subject: '经济基础 + 人力资源管理 双科全开', price: '¥119', tag: '推荐 · 性价比最高', highlight: true, perks: ['双科全量题库与逐项解析', '含 HR 案例分析题专项计分', '全年有效 + 考前新规题库更新', '支持最多 2 台设备云端同步'] },
    { name: '月度体验卡（30天）', subject: '单科全库 30 天', price: '¥29', tag: '考前短期刷题', perks: ['解锁单科全部章节与真题', '含逐项解析与错题本云同步', '随时可叠加续费考季卡'] }
  ]
};
