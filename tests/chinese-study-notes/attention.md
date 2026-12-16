# 注意力机制复习笔记

注意力可以理解为“按相关程度取平均”：给定一个查询，先和每个键算一个分数，再用 softmax 把分数变成权重，最后对值做加权平均。权重都非负且和为 1，所以输出落在各个值的凸包里。

## 评分函数

常见的评分函数有两种。加性注意力把查询和键各自投影后相加，过一层 tanh 再投影成一个标量，好处是查询和键的维度可以不同，代价是多了可学习参数、算得慢一些。

缩放点积注意力直接用查询和键的内积打分，要求两者维度相同。若各分量独立、均值为 0、方差为 1，那么 $d$ 维向量的内积方差是 $d$。维度一大，分数的绝对值跟着变大，softmax 会被推到饱和区，梯度几乎为零。所以要把内积除以 $\sqrt{d}$，让方差回到 1 左右：

$$\mathrm{softmax}\left(\frac{\mathbf{Q}\mathbf{K}^\top}{\sqrt{d}}\right)\mathbf{V}$$

```python
import math
import torch

def scaled_dot_product(q, k, v, valid_lens=None):
    d = q.shape[-1]
    # 除以根号 d，避免分数过大
    scores = torch.bmm(q, k.transpose(1, 2)) / math.sqrt(d)
    weights = masked_softmax(scores, valid_lens)
    return torch.bmm(weights, v)
```

## 掩蔽 softmax

一个批量里的句子长短不一，短句会被填充到同样长度。填充出来的词元不该分到注意力，所以在做 softmax 之前，把超出有效长度的位置换成一个非常小的数（例如 -1e6），这样它们的权重就几乎是 0。解码器里还有另一种掩蔽：生成第 $t$ 个词时不能看见它后面的词，否则训练时等于偷看了答案。

```python
def masked_softmax(scores, valid_lens):
    # 有效长度以外的位置填一个很小的数
    mask = torch.arange(scores.shape[-1])[None, :] < valid_lens[:, None]
    scores[~mask] = -1e6
    return torch.softmax(scores, dim=-1)
```

## 多头注意力

只用一组投影，模型只能学到一种“关注方式”。多头注意力用 $h$ 组独立的线性投影，把查询、键、值映射到不同的子空间，各算一次注意力，再把 $h$ 个输出拼接起来，经过一个输出投影 $W_o$。这样有的头关注相邻的词，有的头关注远处的依赖。实现时一般让每个头的维度等于 $p_o / h$，这样总计算量和单头差不多，而且所有头可以用一次大的矩阵乘法并行算完。

## 自注意力与位置编码

自注意力里查询、键、值都来自同一个序列。和 RNN 比，它没有逐步依赖，所有位置可以并行计算，任意两个词之间的路径长度是 $O(1)$；代价是计算量随序列长度平方增长，即 $O(n^2 d)$。

自注意力本身对词的顺序不敏感：把输入打乱，输出只是跟着打乱。因此 Transformer 要在输入上加位置编码，把“第几个词”的信息注入进去。经典做法用不同频率的正弦和余弦：

$$p_{i,2j} = \sin\left(\frac{i}{10000^{2j/d}}\right),\quad p_{i,2j+1} = \cos\left(\frac{i}{10000^{2j/d}}\right)$$

低维分量变化快、高维分量变化慢，有点像二进制计数里低位翻转得快、高位翻转得慢。另外，对固定偏移 $\delta$，位置 $i+\delta$ 的编码可以由位置 $i$ 的编码经过一个只和 $\delta$ 有关的旋转矩阵得到，所以模型也容易学到相对位置。

## Transformer 的结构

编码器由若干相同的层堆叠，每层两个子层：多头自注意力，以及逐位置的前馈网络（FFN）。前馈网络对每个位置用同一个两层 MLP，所以叫 positionwise。每个子层外面包一层残差连接，再接层规范化，也就是 add&norm；残差相加要求两个输入形状一致。

层规范化（LayerNorm）在单个样本的特征维度上求均值和方差，批量规范化（BatchNorm）在一个批量的同一特征上求。序列长度不一、批量又小的时候，前者更稳定，所以 Transformer 用层规范化。

```python
from torch import nn
ln = nn.LayerNorm(2)
bn = nn.BatchNorm1d(2)
```

解码器每层多一个“编码器-解码器注意力”子层，并且它的自注意力要掩蔽未来位置，以保持自回归。
