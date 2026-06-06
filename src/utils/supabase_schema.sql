---------------------------------------------------------------------------
-- Criação de Tabelas (Execute no SQL Editor do Supabase)
-- Não é necessário usar "create database" pois o Supabase já fornece o DB.
---------------------------------------------------------------------------

---------------------------------------------------------------------------
-- 1. Funcionarios
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS funcionarios (
    idfuncionario SERIAL PRIMARY KEY,
    nome VARCHAR(50) NOT NULL,
    email VARCHAR(100) NOT NULL UNIQUE,
    senha VARCHAR(100) NOT NULL,
    cargo VARCHAR(20) NOT NULL CHECK(cargo in ('vendedor','administrador','caixa')),
    ativo BOOLEAN NOT NULL DEFAULT TRUE
);

---------------------------------------------------------------------------
-- 2. Categorias
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS categorias (
    idcategoria SERIAL PRIMARY KEY,
    nome VARCHAR(100) NOT NULL,
    descricao VARCHAR(200) NULL
);

---------------------------------------------------------------------------
-- 3. Produtos
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produtos (
    idproduto SERIAL PRIMARY KEY,
    nome VARCHAR(100) NOT NULL,
    valorunitario DECIMAL(10,2) NOT NULL CHECK(valorunitario > 0.0),
    estoque INTEGER NOT NULL DEFAULT 0 CHECK(estoque >= 0),
    estoqueminimo INTEGER NOT NULL DEFAULT 0 CHECK(estoqueminimo >= 0),
    ativo BOOLEAN NOT NULL DEFAULT TRUE,
    idcategoria INTEGER NOT NULL REFERENCES categorias(idcategoria)
);

---------------------------------------------------------------------------
-- 4. Pedidos
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedidos (
    idpedido SERIAL PRIMARY KEY,
    datahora TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    valortotal DECIMAL(10,2) NOT NULL DEFAULT 0.00 CHECK(valortotal >= 0.0),
    status VARCHAR(20) NOT NULL DEFAULT 'aberto' CHECK(status in ('aberto','finalizado','cancelado')),
    formapagamento VARCHAR(20) NOT NULL CHECK(formapagamento in ('pix','debito','credito','dinheiro')),
    idfuncionario INTEGER NOT NULL REFERENCES funcionarios(idfuncionario)
);

---------------------------------------------------------------------------
-- 5. ItensPedido
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS itenspedido (
    idpedido INTEGER NOT NULL REFERENCES pedidos(idpedido) ON DELETE CASCADE,
    idproduto INTEGER NOT NULL REFERENCES produtos(idproduto),
    quantidade INTEGER NOT NULL DEFAULT 1 CHECK(quantidade > 0),
    valorunitario DECIMAL(10,2) NOT NULL CHECK(valorunitario > 0.0),
    subtotal DECIMAL(10,2) NOT NULL CHECK(subtotal > 0.0),
    PRIMARY KEY(idpedido, idproduto)
);

---------------------------------------------------------------------------
-- 6. EntradaEstoque
---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS entradaestoque (
    identrada SERIAL PRIMARY KEY,
    quantidade INTEGER NOT NULL CHECK(quantidade > 0),
    precocusto DECIMAL(10,2) NULL CHECK(precocusto > 0.0),
    datahora TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    observacao VARCHAR(200) NULL,
    idproduto INTEGER NOT NULL REFERENCES produtos(idproduto),
    idfuncionario INTEGER NOT NULL REFERENCES funcionarios(idfuncionario)
);

---------------------------------------------------------------------------
-- PERMISSÕES (Garantir que a API consiga acessar as tabelas)
---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

---------------------------------------------------------------------------
-- TRIGGER DE ESTOQUE
---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_verificar_estoque_func()
RETURNS TRIGGER AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.produtos p
    WHERE p.idproduto = NEW.idproduto AND p.estoque < 0
  ) THEN
    RAISE EXCEPTION 'Estoque insuficiente para um ou mais produtos';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_verificar_estoque ON itenspedido;
CREATE TRIGGER trg_verificar_estoque
AFTER INSERT ON public.itenspedido
FOR EACH ROW
EXECUTE FUNCTION trg_verificar_estoque_func();

---------------------------------------------------------------------------
-- STORED PROCEDURE (Finalizar Pedido)
---------------------------------------------------------------------------
CREATE OR REPLACE PROCEDURE sp_finalizar_pedido(
    p_idpedido int,
    p_formapagamento varchar(20)
)
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE public.pedidos
    SET status = 'finalizado',
        formapagamento = p_formapagamento
    WHERE idpedido = p_idpedido;

    UPDATE public.produtos p
    SET estoque = p.estoque - ip.quantidade
    FROM public.itenspedido ip
    WHERE p.idproduto = ip.idproduto
    AND ip.idpedido = p_idpedido;
END;
$$;

-- Permite a API do Supabase chamar a procedure via RPC se necessário
GRANT EXECUTE ON PROCEDURE sp_finalizar_pedido(int, varchar) TO anon, authenticated;

-- Desabilitar RLS (Row Level Security) para simplificar o acesso da API neste momento
ALTER TABLE public.funcionarios DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.categorias DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.produtos DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.pedidos DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.itenspedido DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.entradaestoque DISABLE ROW LEVEL SECURITY;

---------------------------------------------------------------------------
-- INSERTS INICIAIS (Ignora duplicatas via ON CONFLICT)
---------------------------------------------------------------------------
INSERT INTO public.funcionarios (nome, email, senha, cargo, ativo) VALUES 
('Efraim', 'efraimwss@gmail.com', 'admin123', 'administrador', true),
('Super Admin', 'admin@gmail.com', 'admin123', 'administrador', true),
('Administrador', 'florirtanabi@gmail.com', 'adm2026', 'administrador', true),
('Ana Silva', 'ana@florir.com', 'vendedor123', 'vendedor', true),
('Bruno Costa', 'bruno@florir.com', 'vendedor123', 'vendedor', true),
('Carla Mendes', 'carla@florir.com', 'caixa123', 'caixa', true)
ON CONFLICT (email) DO NOTHING;

INSERT INTO public.categorias (idcategoria, nome, descricao) VALUES 
(1, 'Flores', 'Flores naturais e artificiais'),
(2, 'Arranjos', 'Arranjos e buquês prontos'),
(3, 'Vasos', 'Vasos e cachepots decorativos')
ON CONFLICT (idcategoria) DO NOTHING;

INSERT INTO public.produtos (idproduto, nome, valorunitario, estoque, estoqueminimo, ativo, idcategoria) VALUES 
(1, 'Rosa Vermelha', 5.00, 100, 20, true, 1),
(2, 'Buquê Romântico', 85.00, 20, 5, true, 2),
(3, 'Vaso de Cerâmica', 35.00, 30, 5, true, 3)
ON CONFLICT (idproduto) DO NOTHING;

-- Ajusta as sequências após os inserts com ID forçado
SELECT setval('categorias_idcategoria_seq', (SELECT MAX(idcategoria) FROM public.categorias));
SELECT setval('produtos_idproduto_seq', (SELECT MAX(idproduto) FROM public.produtos));

---------------------------------------------------------------------------
-- RECARREGAR CACHE DA API (importante para evitar erro PGRST205)
---------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';

