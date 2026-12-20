---
name: log-analysis
description: 分析服务运行日志，提取异常堆栈与请求 ID。流水线失败转交 ci-diagnosis。
---
从日志中提取第一条错误和对应的请求 ID，引用原始行。没有证据时说明缺失的字段。
