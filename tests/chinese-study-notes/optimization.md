# 优化算法：从动量到 Adam

## 回顾

小批量随机梯度下降每一步只看一部分样本，噪声大但便宜。动量法把过去的梯度做指数加权平均，减少来回震荡。AdaGrad 按每个坐标累计的梯度平方缩放学习率，RMSProp 把这个累计换成指数加权平均，避免学习率一路衰减到 0。

## Adam 的更新

Adam 同时维护两个状态：梯度的一阶矩估计 $\mathbf{v}_t$（动量）和二阶矩估计 $\mathbf{s}_t$：

$$\mathbf{v}_t = \beta_1 \mathbf{v}_{t-1} + (1-\beta_1)\mathbf{g}_t,\qquad \mathbf{s}_t = \beta_2 \mathbf{s}_{t-1} + (1-\beta_2)\mathbf{g}_t^2$$

超参数一般取 $\beta_1 = 0.9$、$\beta_2 = 0.999$，二阶矩的平均比动量慢得多。

由于两个状态都从 0 开始，训练初期它们会明显偏小。除以 $1-\beta^t$ 做偏差校正（bias correction），得到 $\hat{\mathbf{v}}_t$ 和 $\hat{\mathbf{s}}_t$，前几步的估计才不会被 0 拉低。

更新时用校正后的动量除以 $\sqrt{\hat{\mathbf{s}}_t} + \epsilon$，再乘学习率 $\eta$。和 RMSProp 的区别在于：分子用的是动量而不是当前梯度，并且 $\epsilon$ 放在根号外面，通常取 $10^{-6}$。

```python
def adam(params, states, hyperparams):
    beta1, beta2, eps = 0.9, 0.999, 1e-6
    for p, (v, s) in zip(params, states):
        v[:] = beta1 * v + (1 - beta1) * p.grad
        s[:] = beta2 * s + (1 - beta2) * p.grad ** 2
        # 偏差校正
        v_bias_corr = v / (1 - beta1 ** hyperparams['t'])
        s_bias_corr = s / (1 - beta2 ** hyperparams['t'])
        p[:] -= hyperparams['lr'] * v_bias_corr / (torch.sqrt(s_bias_corr) + eps)
```

## Adam 的问题与 Yogi

Adam 并不总能收敛。当某些梯度分量很大或者更新很稀疏时，$\mathbf{s}_t$ 可能变化太快，导致步长失控。Yogi 改写了二阶矩的更新：不再按比例混合 $\mathbf{g}_t^2$，而是只按 $\mathbf{g}_t^2 - \mathbf{s}_{t-1}$ 的符号加减固定幅度，这样二阶矩的变化量不再取决于偏差有多大，更新更平稳。

## 学习率调度

无论用哪种优化器，学习率通常都要随训练衰减，或者先预热再余弦衰减，收敛阶段步长太大会在最优点附近来回跳。
