/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { supabase, isSupabaseConfigured } from './server/supabase';

dotenv.config();

const app = express();
const PORT = 3000;

// Middleware
app.use(express.json());

// In-memory fallbacks if Database URL isn't configured or if connections fail
// Listas em memória (fallback) que entram em ação se a conexão com o Supabase estiver indisponível ou não configurada.
// Isso garante o funcionamento seguro do sistema em qualquer cenário.
let inMemoryProducts: any[] = [];
let inMemorySales: any[] = [];
let inMemoryStockEntries: any[] = [];
let inMemoryEmployees = [
  { id: 1, nome: 'Administrador Efraim', email: 'efraimwss@gmail.com', cargo: 'administrador', ativo: true },
  { id: 2, nome: 'Super Admin', email: 'admin@gmail.com', cargo: 'administrador', ativo: true },
];
let inMemoryCustomers: any[] = [];

/**
 * Função Auxiliar: getAllDbState
 * ----------------------------
 * Recupera de forma rica todos os dados do banco Supabase: produtos, pedidos (com seus funcionários e
 * clientes correspondentes), itens das vendas e histórico de reposição/entrada de estoque.
 * Realiza as transformações de mapeamento para que fiquem no formato aceito pelo front-end da aplicação.
 */
async function getAllDbState() {

  // Fetch products - Busca todos os produtos do Supabase, incluindo as categorias associadas
  const { data: rawProducts, error: errProducts } = await supabase
    .from('produtos')
    .select('*, categorias ( nome )')
    .order('idproduto', { ascending: true });

  if (errProducts) throw new Error("Erro ao buscar produtos: " + errProducts.message);

  // Fetch sales / orders safely if clientes doesn't exist
  // Busca de forma segura os pedidos/vendas. Trata o caso se a relação com a tabela 'clientes' ainda não constar.
  let rawSales: any = [];
  const { data: salesWithClients, error: errSales } = await supabase
    .from('pedidos')
    .select('*, funcionarios ( nome ), clientes ( nome )')
    .order('datahora', { ascending: false });
    
  if (errSales) {
    // If table clientes is missing, fallback to querying without the clientes relationship
    // Caso a tabela clientes não seja encontrada ou dê erro de relacionamento, faz um fallback elegante sem a relação clientes
    const { data: salesNoClients, error: errSales2 } = await supabase
      .from('pedidos')
      .select('*, funcionarios ( nome )')
      .order('datahora', { ascending: false });
    if (!errSales2) {
       rawSales = salesNoClients || [];
    }
  } else {
    rawSales = salesWithClients || [];
  }

  // Fetch sale items - Busca todos os itens de pedidos (produtos, quantidades e preços)
  const { data: rawSaleItems, error: errSaleItems } = await supabase
    .from('itenspedido')
    .select('*, produtos ( nome )');

  // Fetch stock entries - Busca todos os registros de entrada/abastecimento de estoque
  const { data: rawEntries, error: errEntries } = await supabase
    .from('entradaestoque')
    .select('*, produtos ( nome ), funcionarios ( nome )')
    .order('datahora', { ascending: false });

  const products = (rawProducts || []).map((p: any) => ({
    id: String(p.idproduto),
    name: p.nome,
    category: p.categorias?.nome || 'Sem Categoria',
    stock: Number(p.estoque),
    minStock: Number(p.estoqueminimo),
    price: Number(p.valorunitario),
    ativo: p.ativo !== false
  }));

  // Helper map to title case format payment methods
  const mapPaymentMethod = (pm: string): string => {
    switch (pm?.toLowerCase()) {
      case 'pix': return 'Pix';
      case 'debito': return 'Débito';
      case 'credito': return 'Crédito';
      case 'dinheiro': return 'Dinheiro';
      default: return pm || 'Dinheiro';
    }
  };

  const sales = (rawSales || []).map((s: any) => {
    const items = (rawSaleItems || [])
      .filter((item: any) => item.idpedido === s.idpedido)
      .map((item: any) => ({
        productId: String(item.idproduto),
        name: item.produtos?.nome || 'Produto',
        quantity: Number(item.quantidade),
        price: Number(item.valorunitario),
        subtotal: Number(item.subtotal)
      }));
    return {
      id: String(s.idpedido),
      paymentMethod: mapPaymentMethod(s.formapagamento),
      total: Number(s.valortotal),
      date: new Date(s.datahora).toISOString(),
      clienteId: s.idcliente ? Number(s.idcliente) : undefined,
      clienteNome: s.clientes?.nome || undefined,
      items
    };
  });

  const stockEntries = (rawEntries || []).map((e: any) => ({
    id: String(e.identrada),
    productId: String(e.idproduto),
    productName: e.produtos?.nome || 'Produto',
    quantity: Number(e.quantidade),
    costPrice: e.precocusto ? Number(e.precocusto) : undefined,
    employee: e.funcionarios?.nome || 'Funcionário',
    date: new Date(e.datahora).toISOString(),
    observations: e.observacao || undefined
  }));

  return { products, sales, stockEntries };
}

// REST APIs (Endpoints de Controle da API REST)

// 0. Login API - Endpoint de Autenticação (/api/login)
// Verifica se o usuário (colaborador) existe na tabela "funcionarios", está ativo e possui a senha correta.
// Caso o Supabase não esteja configurado, permite fazer o login com permissão de administrador usando as credenciais fictícias padrão.
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, error: 'E-mail e senha são obrigatórios' });
  }

  if (!isSupabaseConfigured()) {
    // Modo offline/fallback: Aceita credenciais seguras prontas dos administradores padrão solicitados
    if (
      (email === 'efraimwss@gmail.com' && password === 'admin123') ||
      (email === 'admin@gmail.com' && password === 'admin123')
    ) {
      return res.json({
        success: true,
        user: {
          email: email,
          name: email === 'admin@gmail.com' ? 'Super Admin' : 'Administrador',
          role: 'administrador'
        }
      });
    }
    return res.status(401).json({ success: false, error: 'Usuário deslogado / Banco Offline' });
  }

  try {
    // Busca o funcionário ativo correspondente ao e-mail e senha informados
    const { data: users, error } = await supabase
      .from('funcionarios')
      .select('*')
      .eq('email', email)
      .eq('senha', password)
      .eq('ativo', true)
      .limit(1);

    if (error || !users || users.length === 0) {
      return res.status(401).json({ success: false, error: 'E-mail ou senha incorretos ou funcionário inativo.' });
    }
    const u = users[0];
    res.json({
      success: true,
      user: {
        email: u.email,
        name: u.nome,
        role: u.cargo
      }
    });
  } catch (err) {
    console.error("Login database error:", err);
    res.status(500).json({ success: false, error: 'Erro interno ao autenticar no banco de dados' });
  }
});

// 1. Get everything on launch - Carregar todo o estado do sistema (/api/bootstrap)
// Chamado no início do carregamento do frontend para trazer produtos, vendas/pedidos e reposições.
app.get('/api/bootstrap', async (req, res) => {
  if (!isSupabaseConfigured()) {
    return res.json({
      usingFallback: true,
      products: inMemoryProducts,
      sales: inMemorySales,
      stockEntries: inMemoryStockEntries
    });
  }

  try {
    const data = await getAllDbState();
    res.json({
      usingFallback: false,
      ...data
    });
  } catch (err) {
    console.error("Database read failed, falling back to local state:", err);
    res.json({
      usingFallback: true,
      products: inMemoryProducts,
      sales: inMemorySales,
      stockEntries: inMemoryStockEntries
    });
  }
});

// 2. Add New Sale - Registrar Nova Venda (/api/sales)
// Grava uma venda realizando as seguintes ações atomizadas:
//  a) Descobre o ID do Funcionário responsável a partir de seu email de login.
//  b) Insere o registro mestre na tabela "pedidos" com o valor total e forma de pagamento.
//  c) Insere múltiplos registros filhos na tabela de relacionamento muitos-para-muitos "itenspedido".
//  d) Executa a Stored Procedure "sp_finalizar_pedido" para decrementar/abater os estoques. 
//     Se a Procedure não estiver presente, efetua o cálculo e atualização de estoque programaticamente de forma manual.
app.post('/api/sales', async (req, res) => {
  const { sale, employeeEmail } = req.body;
  
  if (!sale || !sale.items) {
    return res.status(400).json({ error: 'Falta informações da venda' });
  }

  if (!isSupabaseConfigured()) {
    // Modo offline/fallback em memória
    const idStr = sale.id || `sale-${Date.now()}`;
    const mappedSale = { ...sale, id: idStr };
    inMemorySales = [mappedSale, ...inMemorySales];
    inMemoryProducts = inMemoryProducts.map(p => {
      const soldItem = sale.items.find((item: any) => item.productId === p.id);
      if (soldItem) {
        return {
          ...p,
          stock: Math.max(0, p.stock - soldItem.quantity)
        };
      }
      return p;
    });

    return res.json({
      success: true,
      usingFallback: true,
      products: inMemoryProducts,
      sales: inMemorySales
    });
  }

  try {
    // Identifica o funcionário executor no banco pelo e-mail
    let idFuncionario = 1;
    if (employeeEmail) {
      const { data: funcResult } = await supabase
        .from('funcionarios')
        .select('idfuncionario')
        .eq('email', employeeEmail)
        .limit(1);

      if (funcResult && funcResult.length > 0) {
        idFuncionario = funcResult[0].idfuncionario;
      }
    }

    // Normaliza o texto da forma de pagamento para corresponder ao enum do banco
    const mapPaymentMethodToDb = (method: string): string => {
      switch (method?.toLowerCase()) {
        case 'pix': return 'pix';
        case 'débito': case 'debito': return 'debito';
        case 'crédito': case 'credito': return 'credito';
        case 'dinheiro': return 'dinheiro';
        default: return 'dinheiro';
      }
    };
    const paymentDb = mapPaymentMethodToDb(sale.paymentMethod);
    const idClienteDb = sale.clienteId ? parseInt(String(sale.clienteId), 10) : null;

    const payload: any = {
      valortotal: sale.total,
      status: 'aberto',
      formapagamento: paymentDb,
      idfuncionario: idFuncionario
    };
    if (idClienteDb !== null) {
      payload.idcliente = idClienteDb;
    }

    // Insere o pedido principal para obter o ID gerado
    const { data: insertPedido, error: pediError } = await supabase
      .from('pedidos')
      .insert(payload)
      .select('idpedido');

    if (pediError || !insertPedido || insertPedido.length === 0) {
      throw new Error("Erro ao criar pedido principal");
    }

    const idpedido = insertPedido[0].idpedido;

    // Converte os itens para o formato do banco e vincula ao ID do pedido correspondente
    const itemsToInsert = sale.items.map((item: any) => ({
      idpedido: idpedido,
      idproduto: parseInt(item.productId, 10),
      quantidade: item.quantity,
      valorunitario: item.price,
      subtotal: item.subtotal
    }));

    const { error: itemsError } = await supabase
      .from('itenspedido')
      .insert(itemsToInsert);
    
    if (itemsError) {
      throw new Error("Erro ao gravar os itens do pedido");
    }

    // Dispara a trigger/procedure remota de finalização para abater os estoques e fechar a nota fiscal (se instalada)
    const { error: spError } = await supabase.rpc('sp_finalizar_pedido', {
      p_idpedido: idpedido,
      p_formapagamento: paymentDb
    });

    if (spError) {
      console.warn("Could not call stored procedure. Updating inventory manually fallback.", spError.message);
      // Fallback programático manual caso a procedure sp_finalizar_pedido não exista no seu cluster Supabase
      await supabase
        .from('pedidos')
        .update({ status: 'finalizado' })
        .eq('idpedido', idpedido);
        
      for (const item of itemsToInsert) {
        const { data: prodInfo } = await supabase
           .from('produtos')
           .select('estoque')
           .eq('idproduto', item.idproduto)
           .single();
           
        if (prodInfo) {
           await supabase
             .from('produtos')
             .update({ estoque: prodInfo.estoque - item.quantidade })
             .eq('idproduto', item.idproduto);
        }
      }
    }

    // Retorna todo o estado do banco atualizado para manter o frontend em perfeita sincronia
    const data = await getAllDbState();
    res.json({
      success: true,
      usingFallback: false,
      products: data.products,
      sales: data.sales
    });
  } catch (err: any) {
    console.error("Error committing safe database sale transaction:", err);
    const errorMessage = err?.message || 'Erro ao salvar a venda no banco de dados';
    res.status(500).json({ error: errorMessage });
  }
});

// 3. Add New Stock Entry - Entrada de Estoque / Reposição (/api/stock-entries)
// Registra uma nova movimentação de entrada de estoque, histórico de compra com preço de custo,
// e na sequência soma e atualiza a quantidade de saldo estocado atual do respectivo produto em estoque.
app.post('/api/stock-entries', async (req, res) => {
  const { entry, employeeEmail } = req.body;

  if (!entry || !entry.productId) {
    return res.status(400).json({ error: 'Falta campos obrigatórios no abastecimento' });
  }

  if (!isSupabaseConfigured()) {
    // Fallback offline em memória
    const idStr = entry.id || `se-${Date.now()}`;
    const mappedEntry = { ...entry, id: idStr };
    inMemoryStockEntries = [mappedEntry, ...inMemoryStockEntries];
    inMemoryProducts = inMemoryProducts.map(p => {
      if (p.id === entry.productId) {
        return {
          ...p,
          stock: p.stock + entry.quantity
        };
      }
      return p;
    });

    return res.json({
      success: true,
      usingFallback: true,
      products: inMemoryProducts,
      stockEntries: inMemoryStockEntries
    });
  }

  try {
    // Associa o ID do funcionário abastecedor a partir de seu email ou nome
    let idFuncionario = 1;
    if (employeeEmail) {
      const { data: funcResult } = await supabase.from('funcionarios').select('idfuncionario').eq('email', employeeEmail).limit(1);
      if (funcResult && funcResult.length > 0) {
        idFuncionario = funcResult[0].idfuncionario;
      }
    } else {
      const { data: funcResult } = await supabase.from('funcionarios').select('idfuncionario').ilike('nome', entry.employee || '').limit(1);
      if (funcResult && funcResult.length > 0) {
        idFuncionario = funcResult[0].idfuncionario;
      }
    }

    const prodIdInt = parseInt(entry.productId, 10);

    // Insere o registro de histórico de entrada
    const { error: insertError } = await supabase.from('entradaestoque').insert({
      quantidade: entry.quantity,
      precocusto: entry.costPrice !== undefined ? entry.costPrice : null,
      observacao: entry.observations !== undefined ? entry.observations : null,
      idproduto: prodIdInt,
      idfuncionario: idFuncionario
    });

    if (insertError) {
      if (insertError.code === '42501') throw new Error("Erro de permissão (RLS). Desative RLS na tabela entradaestoque.");
      throw new Error(`Erro ao gravar entrada de estoque: ${insertError.message}`);
    }

    // Obtém o estoque atual e adiciona a nova quantidade para atualizar o produto
    const { data: prodData } = await supabase.from('produtos').select('estoque').eq('idproduto', prodIdInt).single();
    if (prodData) {
      await supabase.from('produtos')
        .update({ estoque: prodData.estoque + entry.quantity })
        .eq('idproduto', prodIdInt);
    }

    const data = await getAllDbState();
    res.json({
      success: true,
      usingFallback: false,
      products: data.products,
      stockEntries: data.stockEntries
    });
  } catch (err) {
    console.error("Error committing stock entry transaction:", err);
    res.status(500).json({ error: 'Erro ao salvar o abastecimento de estoque no banco de dados' });
  }
});

// Settings / Configurações APIs
app.get('/api/config/users', async (req, res) => {
  if (!isSupabaseConfigured()) {
    return res.json({ success: true, users: inMemoryEmployees });
  }
  try {
    const { data: users, error } = await supabase
      .from('funcionarios')
      .select('idfuncionario, nome, email, cargo, ativo')
      .order('idfuncionario', { ascending: true });
    
    if (error) throw error;
    
    // Map idfuncionario to id for the frontend
    const mappedUsers = (users || []).map((u: any) => ({ ...u, id: u.idfuncionario }));
    res.json({ success: true, users: mappedUsers });
  } catch (err) {
    console.error("Error fetching database users:", err);
    res.status(500).json({ error: "Erro ao buscar usuários do banco de dados" });
  }
});

app.post('/api/config/users', async (req, res) => {
  const { nome, email, senha, cargo, ativo } = req.body;
  if (!nome || !email || !senha || !cargo) {
    return res.status(400).json({ error: "Preencha todos os campos obrigatórios" });
  }
  
  if (!isSupabaseConfigured()) {
    const newUser = { id: inMemoryEmployees.length + 1, nome, email, cargo, ativo: ativo !== false };
    inMemoryEmployees.push(newUser);
    return res.json({ success: true, user: newUser });
  }
  
  try {
    const { data: result, error } = await supabase.from('funcionarios').insert({
      nome, email, senha, cargo, ativo: ativo !== false
    }).select('idfuncionario, nome, email, cargo, ativo');

    if (error) {
       console.error("Error creating database user:", error);
       let msg = 'Erro ao criar usuário.';
       if (error.code === '23505') msg = 'Este e-mail já está cadastrado.';
       else if (error.code === '42501') msg = 'Erro de permissão (RLS). Desative o RLS nas tabelas do Supabase ou crie as policies necessárias.';
       else msg = `Erro no banco de dados: ${error.message}`;
       return res.status(500).json({ error: msg });
    }
    
    const mappedUser = result && result.length > 0 ? { ...result[0], id: result[0].idfuncionario } : null;
    res.json({ success: true, user: mappedUser });
  } catch (err: any) {
    console.error("Error creating database user:", err);
    res.status(500).json({ error: 'Erro interno ao criar usuário.' });
  }
});

app.get('/api/config/customers', async (req, res) => {
  if (!isSupabaseConfigured()) {
    return res.json({ success: true, customers: inMemoryCustomers });
  }
  try {
    const { data: customers, error } = await supabase.from('clientes').select('idcliente, nome, cpf, email, telefone, ativo, datacriacao').order('idcliente', { ascending: true });
    
    if (error) {
       console.warn("Table clientes might not exist. Returning empty array.");
       return res.json({ success: true, customers: [] });
    }
    
    const mappedCustomers = (customers || []).map((c: any) => ({ ...c, id: c.idcliente }));
    res.json({ success: true, customers: mappedCustomers });
  } catch (err) {
    console.error("Error fetching database customers. Returning empty array:", err);
    res.json({ success: true, customers: [] });
  }
});

app.post('/api/config/customers', async (req, res) => {
  const { nome, cpf, email, telefone, ativo } = req.body;
  if (!nome) {
    return res.status(400).json({ error: "O nome do cliente é obrigatório" });
  }
  
  if (!isSupabaseConfigured()) {
    const newCustomer = { 
      id: inMemoryCustomers.length + 1, 
      nome, 
      cpf: cpf || '', 
      email: email || '', 
      telefone: telefone || '', 
      ativo: ativo !== false,
      datacriacao: new Date().toISOString()
    };
    inMemoryCustomers.push(newCustomer);
    return res.json({ success: true, customer: newCustomer });
  }
  
  try {
    const { data: result, error } = await supabase.from('clientes').insert({
      nome, cpf: cpf || null, email: email || null, telefone: telefone || null, ativo: ativo !== false
    }).select('idcliente, nome, cpf, email, telefone, ativo, datacriacao');

    if (error) {
       console.error("Error creating database customer:", error);
       let msg = 'Erro ao cadastrar cliente.';
       if (error.code === '23505') msg = 'Este CPF já está cadastrado.';
       else if (error.code === '42501') msg = 'Erro de permissão (RLS). Desative o RLS nas tabelas do Supabase.';
       else msg = `Erro no banco de dados: ${error.message}`;
       return res.status(500).json({ error: msg });
    }
    
    const mappedCustomer = result && result.length > 0 ? { ...result[0], id: result[0].idcliente } : null;
    res.json({ success: true, customer: mappedCustomer });
  } catch (err: any) {
    console.error("Error creating database customer:", err);
    res.status(500).json({ error: 'Erro ao cadastrar cliente.' });
  }
});

// 4. Products Management API: Create Product - Criar Novo Produto (/api/products)
// Valida dados numéricos de estoque e valor unitário, cria a categoria dinamicamente do banco se ela 
// ainda não existir, e insere o novo produto no catálogo do Supabase ou no fallback em memória.
app.post('/api/products', async (req, res) => {
  const { name, category, price, stock, minStock } = req.body;
  if (!name || !category || price === undefined || stock === undefined || minStock === undefined) {
    return res.status(400).json({ error: "Preencha todos os campos obrigatórios." });
  }

  const numericPrice = Number(price);
  const numericStock = Number(stock);
  const numericMinStock = Number(minStock);

  if (isNaN(numericPrice) || numericPrice <= 0) {
    return res.status(400).json({ error: "O preço deve ser um número maior que zero." });
  }
  if (isNaN(numericStock) || numericStock < 0) {
    return res.status(400).json({ error: "O estoque deve ser um número maior ou igual a zero." });
  }
  if (isNaN(numericMinStock) || numericMinStock < 0) {
    return res.status(400).json({ error: "O estoque mínimo deve ser um número maior ou igual a zero." });
  }

  if (!isSupabaseConfigured()) {
    // Fallback em memória
    const newId = `p-${Date.now()}`;
    const newProduct = {
      id: newId,
      name,
      category,
      price: numericPrice,
      stock: numericStock,
      minStock: numericMinStock,
      ativo: true
    };
    inMemoryProducts.push(newProduct);
    return res.json({ success: true, products: inMemoryProducts });
  }

  try {
    let categoryId = 4; // Categoria padrão 'Plantas'
    const cleanCategory = category.trim();

    const { data: existingCat } = await supabase.from('categorias').select('idcategoria').ilike('nome', cleanCategory).limit(1);

    if (existingCat && existingCat.length > 0) {
      categoryId = existingCat[0].idcategoria;
    } else {
      // Cria a nova categoria em tempo real
      const { data: insertedCat } = await supabase.from('categorias').insert({
        nome: cleanCategory,
        descricao: `Categoria criada automaticamente para ${name}`
      }).select('idcategoria');
      if (insertedCat && insertedCat.length > 0) {
         categoryId = insertedCat[0].idcategoria;
      }
    }

    const { error: prodErr } = await supabase.from('produtos').insert({
      nome: name,
      valorunitario: numericPrice,
      estoque: numericStock,
      estoqueminimo: numericMinStock,
      ativo: true,
      idcategoria: categoryId
    });
    
    if (prodErr) {
       if (prodErr.code === '42501') throw new Error("Erro de permissão (RLS) ao criar produto. Desative o RLS.");
       throw new Error(prodErr.message);
    }

    const data = await getAllDbState();
    res.json({ success: true, products: data.products });
  } catch (err) {
    console.error("Error creating product:", err);
    res.status(500).json({ error: "Erro ao cadastrar produto no banco de dados." });
  }
});

// Products Management API: Toggle Product Active Status (Pause/Play) - Ativar / Inativar Produto
// Inverte de forma simples e rápida a tag lógico 'ativo' de um produto no banco ou em memória.
app.put('/api/products/:id/toggle-active', async (req, res) => {
  const { id } = req.params;

  if (!isSupabaseConfigured()) {
    // Fallback em memória
    inMemoryProducts = inMemoryProducts.map(p => {
      if (p.id === id) {
        return { ...p, ativo: p.ativo === false ? true : false };
      }
      return p;
    });
    return res.json({ success: true, products: inMemoryProducts });
  }

  try {
    const idInt = parseInt(id, 10);
    if (isNaN(idInt)) {
      return res.status(400).json({ error: "ID de produto inválido." });
    }

    // Busca o status atual para invertê-lo
    const { data: prod } = await supabase.from('produtos').select('ativo').eq('idproduto', idInt).single();
    if (prod) {
       await supabase.from('produtos').update({ ativo: !prod.ativo }).eq('idproduto', idInt);
    }

    const data = await getAllDbState();
    res.json({ success: true, products: data.products });
  } catch (err) {
    console.error("Error toggling product active state:", err);
    res.status(500).json({ error: "Erro ao modificar status do produto no banco de dados." });
  }
});

// Configurações: Toggle Employee Active Status - Ativar / Inativar Funcionário
// Desativa ou reativa colaboradores na base do Supabase com recarga segura e ordenada da equipe.
app.put('/api/config/users/:id/toggle-active', async (req, res) => {
  const { id } = req.params;

  if (!isSupabaseConfigured()) {
    inMemoryEmployees = inMemoryEmployees.map(u => {
      if (String(u.id) === String(id)) {
        return { ...u, ativo: u.ativo === false ? true : false };
      }
      return u;
    });
    return res.json({ success: true, users: inMemoryEmployees });
  }

  try {
    const idInt = parseInt(id, 10);
    if (isNaN(idInt)) {
      return res.status(400).json({ error: "ID de funcionário inválido." });
    }

    const { data: user } = await supabase.from('funcionarios').select('ativo').eq('idfuncionario', idInt).single();
    if (user) {
      await supabase.from('funcionarios').update({ ativo: !user.ativo }).eq('idfuncionario', idInt);
    }

    const { data: users, error } = await supabase
      .from('funcionarios')
      .select('idfuncionario, nome, email, cargo, ativo')
      .order('idfuncionario', { ascending: true });
    
    if (error) throw error;
    const mappedUsers = (users || []).map((u: any) => ({ ...u, id: u.idfuncionario }));
    res.json({ success: true, users: mappedUsers });
  } catch (err) {
    console.error("Error toggling employee active state:", err);
    res.status(500).json({ error: "Erro ao modificar status do funcionário." });
  }
});

// Configurações: Toggle Customer Active Status - Ativar / Inativar Cliente
// Permite habilitar ou suspender movimentações e vínculos comerciais relativos a um cliente do PDV.
app.put('/api/config/customers/:id/toggle-active', async (req, res) => {
  const { id } = req.params;

  if (!isSupabaseConfigured()) {
    inMemoryCustomers = inMemoryCustomers.map(c => {
      if (String(c.id) === String(id)) {
        return { ...c, ativo: c.ativo === false ? true : false };
      }
      return c;
    });
    return res.json({ success: true, customers: inMemoryCustomers });
  }

  try {
    const idInt = parseInt(id, 10);
    if (isNaN(idInt)) {
      return res.status(400).json({ error: "ID de cliente inválido." });
    }

    const { data: customer } = await supabase.from('clientes').select('ativo').eq('idcliente', idInt).single();
    if (customer) {
      await supabase.from('clientes').update({ ativo: !customer.ativo }).eq('idcliente', idInt);
    }

    const { data: customers, error } = await supabase
      .from('clientes')
      .select('idcliente, nome, cpf, email, telefone, ativo, datacriacao')
      .order('idcliente', { ascending: true });
    
    if (error) throw error;
    const mappedCustomers = (customers || []).map((c: any) => ({ ...c, id: c.idcliente }));
    res.json({ success: true, customers: mappedCustomers });
  } catch (err) {
    console.error("Error toggling customer active state:", err);
    res.status(500).json({ error: "Erro ao modificar status do cliente." });
  }
});

// Serve frontend with hot reloading/static routing
async function init() {
  if (isSupabaseConfigured()) {
    console.log("Supabase REST API configured successfully!");
  } else {
    console.log("Supabase not configured, starting server in fallback mode");
  }

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    // Serve fallback React SPA
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌸 Flora PDV full-stack server running on http://0.0.0.0:${PORT}`);
  });
}

init();
