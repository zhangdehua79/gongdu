# 内置默认书目目录（可选）

将符合 `BuiltinBookDefinition` 结构的 `.json` 电子书文件放入此目录（封面等图片资源放入 `assets/` 子目录，通过 `/api/builtin-assets/<文件名>` 访问），服务启动及新用户注册时会自动为每个用户幂等入架默认书目。

若本目录为空，系统会静默跳过，不影响正常运行。私有/未公开发表的原创样书已通过 `.gitignore` 排除在公开仓库之外。

示例结构（`sample.json`）：

```json
{
  "slug": "sample-book-v1",
  "title": "示例书名",
  "author": "作者名",
  "coverUrl": "/api/builtin-assets/sample-cover.webp",
  "category": "通用精读",
  "learningStyle": "auto",
  "aiStrictness": "objective",
  "aiReplyMode": "selective",
  "learningGoal": "",
  "chapters": [
    {
      "title": "第一章 开篇",
      "content": "正文段落一\n\n正文段落二"
    }
  ]
}
```
