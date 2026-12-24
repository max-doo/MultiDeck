# 常用命令

- `lark-cli --version`：确认 CLI 版本。
- `lark-cli auth status`：查看登录态与授权范围。
- `lark-cli docs --help`：查看文档读写命令。
- `lark-cli sheets --help`：查看表格读写命令。
- `lark-cli calendar +agenda`：查看近期日程。
- `lark-cli im --help`：查看消息与群聊命令。

写操作应先读取目标内容或元数据确认对象，再执行修改。不要在命令行参数或日志中回显访问令牌。
