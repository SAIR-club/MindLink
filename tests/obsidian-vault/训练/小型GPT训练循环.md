# 小型 GPT 的训练循环

每一步取一批文本，输入是前面的词元，目标是向后错开一位的同一段词元。

```python
for step in range(steps):
    x, y = batch()
    logits = model(x)
    loss = cross_entropy(logits.view(-1, vocab), y.view(-1))
    optimizer.zero_grad()
    loss.backward()
    optimizer.step()
```

损失下降得慢时，先检查学习率预热，再检查 [[分词]] 是否把常见词切得太碎。

![[讲义第三章.pdf]]
