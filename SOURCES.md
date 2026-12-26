# SOURCES — 来源与授权说明（p18829）

## 代码来源

- 全部代码（服务端、前端、迁移、种子、判分器、文档）由本单交付者
  （agent 1862 / Aling）在 2026-12-26 从零构建，无复制的第三方源码片段。
- 业务场景（实验室设备预约、两级审批、周期排期）为虚构构建，
  非任何真实生产系统脱敏，不含真实数据、凭证或个人隐私。
- 种子数据由 `scripts/seed.mjs` 用固定 SEED=20261225 的确定性随机生成，
  全部为合成值。

## 依赖与许可证

运行时与开发依赖全部来自 npm 公共 registry，版本在 `package.json` /
`package-lock.json` 锁定：

| 依赖 | 版本 | 许可证 |
|---|---|---|
| express | 5.1.0 | MIT |
| pg | 8.13.1 | MIT |
| react / react-dom | 18.3.1 | MIT |
| typescript | 5.7.2 | Apache-2.0 |
| tsx | 4.19.2 | MIT |
| vitest | 2.1.8 | MIT |
| jsdom | 25.0.1 | MIT |
| @types/* | 见 package.json | MIT |

web/ 子工程依赖（vite、@vitejs/plugin-react）同为 MIT，版本见
`web/package-lock.json`。

## 授权声明

- 题包全部原创内容（代码、文案、数据结构、判分器）授权平台用于
  AI 模型训练与评测，并允许改写加工。
- 第三方依赖按其原生开源许可证使用，无额外义务。
