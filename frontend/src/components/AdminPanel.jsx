import React, { useState, useEffect } from 'react';
import { api } from '../api.js';

export default function AdminPanel({ onChanged }) {
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState(0);
  const [logs, setLogs] = useState([]);
  const [error, setError] = useState('');

  async function loadLogs() {
    try {
      setLogs(await api.getLogs());
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadLogs();
    const t = setInterval(loadLogs, 4000);
    return () => clearInterval(t);
  }, []);

  async function handleAddMaterial(e) {
    e.preventDefault();
    setError('');
    try {
      await api.addMaterial(name, Number(quantity));
      setName('');
      setQuantity(0);
      onChanged();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section className="panel admin-panel">
      <h2>管理員功能</h2>

      <form className="order-form" onSubmit={handleAddMaterial}>
        <input placeholder="新材料名稱" value={name} onChange={(e) => setName(e.target.value)} required />
        <input type="number" min="0" placeholder="初始庫存" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        <button type="submit">新增材料</button>
      </form>
      {error && <div className="error-text">{error}</div>}

      <h3>全廠生產流水帳</h3>
      <table>
        <thead>
          <tr><th>時間</th><th>產品</th><th>數量</th><th>狀態</th><th>訊息</th><th>發起人</th><th>Worker</th></tr>
        </thead>
        <tbody>
          {logs.map((l) => (
            <tr key={l.id} className={l.status === 'SUCCESS' ? '' : 'log-rejected'}>
              <td>{new Date(l.created_at).toLocaleString()}</td>
              <td>{l.product_name || '-'}</td>
              <td>{l.quantity}</td>
              <td>{l.status}</td>
              <td>{l.message}</td>
              <td>{l.requested_by || '-'}</td>
              <td>{l.worker_tag || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
