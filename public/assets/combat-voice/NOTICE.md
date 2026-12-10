# 战斗语音来源

六条简短台词为本游戏编写，使用 Piper 的普通话超文（chaowen medium）模型在本地合成、混音与压缩；未使用真人录音或其他游戏的音效作为素材。游戏只分发这六个音频文件，不包含声学模型或合成工具。

- [超文模型及模型卡](https://huggingface.co/rhasspy/piper-voices/tree/main/zh/zh_CN/chaowen/medium)：模型仓库 MIT；普通话数据来自 [Open Home Foundation Voice Datasets](https://github.com/OHF-Voice/voice-datasets)，模型卡标记为 CC0。
- 上游英文基础模型使用 [Hi-Fi TTS](https://www.openslr.org/109/) 的 92 号朗读者 Cori Samuel，资料按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 提供。
- 处理：固定拼音、裁剪留白、角色化轻微变调与变速、低通和淡入淡出。发布音频为单声道 MP3。

| 文件 | 台词 |
| --- | --- |
| duo-skill.mp3 | 上！ |
| duo-ult.mp3 | 一起上！ |
| office-skill.mp3 | 接招！ |
| office-ult.mp3 | 散会！ |
| girl-skill.mp3 | 起！ |
| girl-ult.mp3 | 跟上！ |
